// Continue one recorded, genuinely failing implementation with one observed test counterexample.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	type AgentEvent,
	type AgentMessage,
	type AgentTool,
	runAgentLoop,
	type StreamFn,
} from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type Model, type TranscriptContext } from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import { obj, str } from "@earendil-works/pi-schema";
import { expect, it } from "../pi/node_modules/vitest/dist/index.js";
import { convertToLlm } from "../pi/packages/coding-agent/src/core/messages.ts";

interface Configuration {
	id: string;
	baseUrl: string;
	contextWindow: number;
	maxTokens: number;
	temperature: number;
	api?: "openai-completions" | "openai-responses";
}

interface ScoredCase {
	id: string;
	passed: boolean;
	actual_output?: string;
	expected_rows?: string[][];
}

const enabled = process.env.PI_EXPERIMENT_RECOVERY === "1";
const sourceRoot = resolve("evidence/run-02");
const outputRoot = resolve(process.env.PI_EXPERIMENT_RECOVERY_OUTPUT ?? "evidence/recovery-run02-normal");

function save(path: string, value: unknown): void {
	mkdirSync(resolve(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2));
}

function hash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

it.skipIf(!enabled)(
	"continues the recorded run-02 failure using one counterexample and scores the submitted repair",
	async () => {
		mkdirSync(outputRoot, { recursive: true });
		const events: AgentEvent[] = [];
		const calls: { number: number; status: string; error?: string }[] = [];
		let failureKind: string | undefined;
		let submissions = 0;
		try {
			const config = JSON.parse(
				readFileSync(process.env.PI_EXPERIMENT_CONFIG ?? "model-config.json", "utf8"),
			) as Configuration;
			const endpoint = new URL(config.baseUrl);
			if (
				endpoint.origin !== "https://api.openai.com" ||
				endpoint.pathname.replace(/\/$/u, "") !== "/v1" ||
				endpoint.username ||
				endpoint.password ||
				endpoint.search ||
				endpoint.hash
			) {
				throw new Error("Recovery requires the standard https://api.openai.com/v1 endpoint");
			}
			if (!config.id || !Number.isFinite(config.contextWindow) || !Number.isFinite(config.maxTokens)) {
				throw new Error("Model configuration is incomplete");
			}
			const apiKey = process.env.PI_EXPERIMENT_API_KEY;
			if (!apiKey) throw new Error("Missing PI_EXPERIMENT_API_KEY");
			const model: Model<"openai-completions" | "openai-responses"> = {
				id: config.id,
				name: config.id,
				provider: "experiment-provider",
				api: config.api ?? "openai-completions",
				baseUrl: config.baseUrl,
				contextWindow: config.contextWindow,
				maxTokens: config.maxTokens,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			};

			const requestText = readFileSync(join(sourceRoot, "03-normal-request.json"), "utf8");
			const messageText = readFileSync(join(sourceRoot, "normal/messages.json"), "utf8");
			const beforeCode = readFileSync(join(sourceRoot, "normal/solution.py"), "utf8");
			const recordedRequest = JSON.parse(requestText) as { context: TranscriptContext; model: string };
			const recordedMessages = JSON.parse(messageText) as AgentMessage[];
			const beforeScore = JSON.parse(readFileSync(join(sourceRoot, "normal/score.json"), "utf8")) as {
				passed: number;
				total: number;
				results: ScoredCase[];
			};
			const failedCase = beforeScore.results.find((item) => item.id === "last_position_order");
			if (!failedCase || failedCase.passed || !failedCase.actual_output) {
				throw new Error("The recorded source has no failing last_position_order counterexample");
			}
			if (recordedRequest.model !== config.id) throw new Error("Recovery model differs from the recorded source model");
			const expectedRows = [
				["order_id", "customer", "amount_cent"],
				["B", "b", "2"],
				["A", "new", "3"],
				["C", "c", "4"],
			];
			expect(failedCase.expected_rows).toEqual(expectedRows);
			// The request already contains the final task prompt and tool declaration.
			// Append only the actual assistant submission and its tool result.
			const completedTurn = recordedMessages.filter(
				(message) => message.role === "assistant" || message.role === "toolResult",
			);
			const submittedCalls = completedTurn.flatMap((message) =>
				message.role === "assistant"
					? message.content.filter((block) => block.type === "toolCall" && block.name === "submit_code")
					: [],
			);
			if (!submittedCalls.some((call) => call.type === "toolCall" && call.arguments.code === beforeCode)) {
				throw new Error("Recorded assistant submission does not match the failing source file");
			}
			const messages: AgentMessage[] = [...recordedRequest.context.messages, ...completedTurn];
			const feedback = {
				caseId: "last_position_order",
				input: "order_id,customer,amount_cent\nA,old,1\nB,b,2\nA,new,3\nC,c,4\n",
				actualOutput: failedCase.actual_output,
				expectedOutput: `${expectedRows.map((row) => row.join(",")).join("\n")}\n`,
			};
			const feedbackText = [
				"上一版 clean_csv 在下面这个测试输入上的输出与预期不一致。请根据这一个测试结果修正代码，通过 submit_code 提交完整的 Python 模块。",
				"输入 CSV：",
				feedback.input,
				"上一版的实际输出：",
				feedback.actualOutput,
				"预期输出：",
				feedback.expectedOutput,
			].join("\n");
			writeFileSync(join(outputRoot, "before.py"), beforeCode);
			save(join(outputRoot, "before-score.json"), beforeScore);
			save(join(outputRoot, "feedback.json"), { ...feedback, text: feedbackText });
			save(join(outputRoot, "input.json"), { messages, feedback: feedbackText });
			save(join(outputRoot, "protocol.json"), {
				purpose: "Feedback repair of an observed implementation error; not evidence of compaction forgetting",
				source: "run-02/normal",
				sourceRequestSha256: hash(requestText),
				sourceMessagesSha256: hash(messageText),
				sourceCodeSha256: hash(beforeCode),
				model: config.id,
				api: model.api,
				baseUrl: config.baseUrl,
				temperature: config.temperature,
				maxTokens: config.maxTokens,
				maxModelCalls: 2,
				feedbackCases: [feedback.caseId],
				appendedRecordedRoles: completedTurn.map((message) => message.role),
			});

			const totalSignal = AbortSignal.timeout(300000);
			const provider: StreamFn = async (activeModel, context, options) => {
				if (calls.length >= 2) {
					failureKind = "model_call_limit";
					throw new Error("Stopped at the predeclared two-model-call recovery limit");
				}
				const call: { number: number; status: string; error?: string } = {
					number: calls.length + 1,
					status: "started",
				};
				calls.push(call);
				const prefix = join(outputRoot, `${String(call.number).padStart(2, "0")}-recovery`);
				save(join(outputRoot, "calls.json"), calls);
				save(`${prefix}-request.json`, {
					model: activeModel.id,
					api: activeModel.api,
					temperature: config.temperature,
					context,
				});
				try {
					const response = await completeSimple(activeModel, context, {
						...options,
						apiKey,
						temperature: config.temperature,
						maxTokens: config.maxTokens,
						maxRetries: 0,
						signal: AbortSignal.any([totalSignal, options?.signal ?? totalSignal, AbortSignal.timeout(120000)]),
						cacheRetention: "none",
					});
					call.status = response.stopReason;
					save(`${prefix}-response.json`, response);
					save(join(outputRoot, "calls.json"), calls);
					const stream = createAssistantMessageEventStream();
					if (response.stopReason === "pending") {
						failureKind = "provider_pending";
						throw new Error("Provider returned an unfinished response");
					}
					if (response.stopReason === "error" || response.stopReason === "aborted") {
						failureKind = response.stopReason === "error" ? "provider_error" : "provider_aborted";
						stream.push({ type: "error", reason: response.stopReason, error: response });
					} else {
						stream.push({ type: "done", reason: response.stopReason, message: response });
					}
					return stream;
				} catch (error) {
					failureKind ??= "provider_exception";
					call.status = failureKind;
					call.error = error instanceof Error ? error.message : String(error);
					save(join(outputRoot, "calls.json"), calls);
					throw error;
				}
			};
			const schema = obj({ code: str() });
			const submit: AgentTool<typeof schema> = {
				name: "submit_code",
				label: "Submit Python solution",
				description: "Save the final Python module implementing clean_csv(text: str) -> str.",
				parameters: schema,
				async execute(_id, args) {
					submissions++;
					writeFileSync(join(outputRoot, `submission-${submissions}.py`), args.code);
					writeFileSync(join(outputRoot, "solution.py"), args.code);
					return { content: [{ type: "text", text: "Solution saved." }], details: { saved: true }, terminate: true };
				},
			};
			const finalMessages = await runAgentLoop(
				[{ role: "user", content: feedbackText, timestamp: Date.now() }],
				{ messages, tools: [submit] },
				{ model, convertToLlm, apiKey, temperature: config.temperature, maxTokens: config.maxTokens },
				(event) => {
					events.push(event);
					save(join(outputRoot, "events.json"), events);
				},
				totalSignal,
				provider,
			);
			save(join(outputRoot, "messages.json"), finalMessages);
			expect(calls.length).toBeLessThanOrEqual(2);
			if (failureKind || submissions === 0) {
				save(join(outputRoot, "status.json"), {
					status: failureKind ?? "no_submission",
					modelCalls: calls.length,
					submissions,
					stopReasons: calls.map((call) => call.status),
				});
				if (failureKind) throw new Error(`Recovery ended with ${failureKind}`);
				return;
			}
			const scoring = spawnSync(
				"python3",
				[resolve("score.py"), join(outputRoot, "solution.py"), "--output", join(outputRoot, "score.json")],
				{ encoding: "utf8", timeout: 120000 },
			);
			writeFileSync(join(outputRoot, "score-stdout.txt"), scoring.stdout ?? "");
			writeFileSync(join(outputRoot, "score-stderr.txt"), scoring.stderr ?? "");
			if (scoring.error || (scoring.status !== 0 && scoring.status !== 1)) {
				failureKind = "scoring_error";
				throw scoring.error ?? new Error(`Scoring process exited ${scoring.status}`);
			}
			const score = JSON.parse(readFileSync(join(outputRoot, "score.json"), "utf8")) as {
				passed: number;
				total: number;
				success: boolean;
			};
			save(join(outputRoot, "status.json"), {
				status: "completed",
				modelCalls: calls.length,
				submissions,
				before: { passed: beforeScore.passed, total: beforeScore.total },
				after: { passed: score.passed, total: score.total, success: score.success },
				feedbackCases: [feedback.caseId],
			});
		} catch (error) {
			save(join(outputRoot, "events.json"), events);
			save(join(outputRoot, "calls.json"), calls);
			save(join(outputRoot, "status.json"), {
				status: failureKind ?? "experiment_error",
				modelCalls: calls.length,
				submissions,
				error: error instanceof Error ? error.message : String(error),
			});
			throw error;
		}
	},
	420000,
);
