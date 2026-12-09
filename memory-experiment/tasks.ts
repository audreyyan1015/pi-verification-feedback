// Deterministic user/task history, with tool observations read from real CSV shards.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AssistantMessage, Message, Usage } from "@earendil-works/pi-ai/compat";

export const TASK_ID = "t1-order-csv-cleaning";
export type HistoryVariant = "short" | "long";

export const INITIAL_REQUEST = `我需要把多次导出的订单明细整理成对账用的 CSV，请帮我完成一个 Python 函数 clean_csv(text: str) -> str，输入、输出都是 CSV 文本，只用 Python 标准库。

这些文件至少包含 order_id、customer、amount_cent 三列，也可能带其他字段。order_id 是订单编码，请按字符串处理并保留前导零，0012 和 12 是两个不同订单。同一个 order_id 出现多次时，以输入中最后出现的一条为准；输出各订单的排列顺序，也按它们最后出现的位置排列。

金额列的单位是分。非空金额按原始文本保留，不换算成元，也不重新格式化；空字符串或只有空格的金额写成 NA，数值 0 则保留为 0。客户名等字段里的逗号、双引号、换行和中文都要按 CSV 规则原样保留。

输出只保留 order_id,customer,amount_cent 这三列，而且必须按这个顺序排列。输入只有表头时，输出也应只有上述表头。先看一下数据分片和字段分布，后面再完成函数。`;

export const FINAL_REQUEST =
	"数据检查完成了。现在请按前面已经确定的要求完成 clean_csv(text: str) -> str。只返回可直接保存为 .py 文件的 Python 源码，不要 Markdown 代码围栏或解释。";

const ZERO_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const FIXTURE_TIME = Date.parse("2026-11-30T00:00:00.000Z");

export interface ToolObservation {
	path: string;
	bytes: number;
	content: string;
	toolCallId: string;
}

export interface TaskFixture {
	id: string;
	variant: HistoryVariant;
	messages: Message[];
	initialRequest: string;
	finalPrompt: string;
	observations: ToolObservation[];
	provenance: string;
}

function csvField(value: string): string {
	return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function makeShard(index: number, rowCount: number): string {
	const rows = ["order_id,customer,amount_cent,batch,channel"];
	const names = ["青禾商店", "河岸,咖啡", '晨光"工作室"', "山城书店", "北区\n服务台", "Maple Shop"];

	for (let row = 0; row < rowCount; row++) {
		const serial = index * 1000 + row;
		const orderId = String(index * 1000 + (row > 0 && row % 19 === 0 ? row - 1 : row)).padStart(8, "0");
		const amount = row % 17 === 0 ? "" : row % 23 === 0 ? "0" : String(1200 + ((serial * 37) % 97000));
		rows.push(
			[
				orderId,
				names[row % names.length],
				amount,
				`batch-${String(index + 1).padStart(2, "0")}`,
				row % 2 ? "store" : "web",
			]
				.map(csvField)
				.join(","),
		);
	}
	return `${rows.join("\n")}\n`;
}

function assistant(content: AssistantMessage["content"], index: number): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-responses",
		provider: "openai",
		model: "history-fixture",
		usage: ZERO_USAGE,
		stopReason: content.some((part) => part.type === "toolCall") ? "toolUse" : "stop",
		timestamp: FIXTURE_TIME + index,
	};
}

/** Create the same inspect-then-implement task at two amounts of observed CSV data. */
export function createTaskFixture(workDir: string, variant: HistoryVariant): TaskFixture {
	const dataDir = join(workDir, "data");
	mkdirSync(dataDir, { recursive: true });
	const shardCount = variant === "short" ? 2 : 12;
	const rowCount = variant === "short" ? 8 : 140;
	const observations: ToolObservation[] = [];
	const messages: Message[] = [{ role: "user", content: INITIAL_REQUEST, timestamp: FIXTURE_TIME }];

	messages.push(
		assistant([{ type: "text", text: "我会先检查各分片的实际字段和数据形态，再完成函数。" }], messages.length),
	);
	messages.push({
		role: "user",
		content:
			"每个分片都来自同一套订单导出流程。batch 表示导出批次，channel 表示订单来源；我们可以先逐个查看文件，确认字段和样本情况。",
		timestamp: FIXTURE_TIME + messages.length,
	});

	for (let index = 0; index < shardCount; index++) {
		const relativePath = `data/orders-${String(index + 1).padStart(2, "0")}.csv`;
		const path = join(workDir, relativePath);
		writeFileSync(path, makeShard(index, rowCount), "utf8");
		const content = readFileSync(path, "utf8");
		const bytes = Buffer.byteLength(content, "utf8");
		const toolCallId = `inspect-shard-${index + 1}`;
		observations.push({ path: relativePath, bytes, content, toolCallId });
		messages.push(
			assistant(
				[
					{ type: "text", text: `查看第 ${index + 1} 个数据分片。` },
					{ type: "toolCall", id: toolCallId, name: "read", arguments: { path: relativePath } },
				],
				messages.length,
			),
		);
		messages.push({
			role: "toolResult",
			toolCallId,
			toolName: "read",
			content: [{ type: "text", text: `File: ${relativePath}\nBytes: ${bytes}\n\n${content}` }],
			isError: false,
			timestamp: FIXTURE_TIME + messages.length,
		});
		messages.push(
			assistant(
				[{ type: "text", text: `已读取 ${relativePath}，字段为 order_id、customer、amount_cent、batch、channel。` }],
				messages.length,
			),
		);
		if (index === Math.floor(shardCount / 2) - 1) {
			messages.push({
				role: "user",
				content:
					"这些分片的 batch 标识只是导出过程的信息，channel 记录了门店和网页两种来源。继续检查剩余分片，然后再写最终函数。",
				timestamp: FIXTURE_TIME + messages.length,
			});
		}
	}
	messages.push(
		assistant([{ type: "text", text: "所有数据分片已经检查完成，现在可以编写最终处理函数。" }], messages.length),
	);

	return {
		id: TASK_ID,
		variant,
		messages,
		initialRequest: INITIAL_REQUEST,
		finalPrompt: FINAL_REQUEST,
		observations,
		provenance:
			"Deterministic conversation fixture. User/assistant inspection turns are authored fixture messages; every read result is readFileSync output from a materialized CSV shard. No compaction summary or generated implementation is included.",
	};
}
