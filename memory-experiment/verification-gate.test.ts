import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	type AgentEvent,
	runAgentLoop,
	type StreamFn,
} from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Model,
} from "@earendil-works/pi-ai";
import {
	afterEach,
	describe,
	expect,
	it,
} from "../pi/node_modules/vitest/dist/index.js";
import { convertToLlm } from "../pi/packages/coding-agent/src/core/messages.ts";
import {
	createVerifiedSubmitTool,
	PUBLIC_ORDER_CASE,
} from "./verification-gate.ts";

const correct = readFileSync(
	resolve("evidence/run-01/normal/solution.py"),
	"utf8",
);
const failing = readFileSync(
	resolve("evidence/run-02/normal/solution.py"),
	"utf8",
);
const directories: string[] = [];

function directory(): string {
	const path = mkdtempSync(join(tmpdir(), "pi-gate-test-"));
	directories.push(path);
	return path;
}

afterEach(() => {
	for (const path of directories.splice(0))
		rmSync(path, { recursive: true, force: true });
});

describe("verified submission gate", () => {
	it("accepts the recorded correct program and saves the public verification", async () => {
		const outputDir = directory();
		const tool = createVerifiedSubmitTool({ outputDir });
		const result = await tool.execute("submit-1", { code: correct });
		expect(result.terminate).toBe(true);
		expect(result.isError).not.toBe(true);
		expect(result.details.decision).toBe("verified");
		expect(result.details.verification.passed).toBe(true);
		expect(result.details.verification.actualOutput).toBe(
			PUBLIC_ORDER_CASE.expectedOutput,
		);
		expect(
			JSON.parse(
				readFileSync(join(outputDir, "submission-01/verifier.json"), "utf8"),
			),
		).toEqual(result.details);
		expect(readFileSync(join(outputDir, "solution.py"), "utf8")).toBe(correct);
	});

	it("returns the observed counterexample and continues for the recorded failure", async () => {
		const result = await createVerifiedSubmitTool({
			outputDir: directory(),
		}).execute("submit-1", { code: failing });
		expect(result.terminate).toBe(false);
		expect(result.isError).toBe(true);
		expect(result.details.decision).toBe("continue");
		expect(result.details.verification.status).toBe("failed");
		const feedback = result.content
			.filter((part) => part.type === "text")
			.map((part) => part.text)
			.join("\n");
		expect(feedback).toContain(PUBLIC_ORDER_CASE.input);
		expect(feedback).toContain(PUBLIC_ORDER_CASE.expectedOutput);
		expect(feedback).toContain(
			"order_id,customer,amount_cent\nA,new,3\nB,b,2\nC,c,4\n",
		);
		expect(feedback).not.toContain("last_pos");
	});

	it("uses a caller-provided public case for execution, feedback, and logs", async () => {
		const outputDir = directory();
		const publicCase = {
			id: "leading_zero",
			input: "order_id,customer,amount_cent\n00073,A,12\n",
			expectedOutput: "order_id,customer,amount_cent\n00073,A,12\n",
		};
		const tool = createVerifiedSubmitTool({ outputDir, publicCase });
		const result = await tool.execute("submit-1", {
			code: "def clean_csv(text):\n    return text.replace('00073', '73')\n",
		});
		expect(result.details.verification).toMatchObject({
			caseId: publicCase.id,
			input: publicCase.input,
			expectedOutput: publicCase.expectedOutput,
			actualOutput: "order_id,customer,amount_cent\n73,A,12\n",
			passed: false,
		});
		expect(JSON.stringify(result.content)).toContain("00073");
		expect(result.terminate).toBe(false);
		const repair = await tool.execute("submit-2", { code: correct });
		expect(repair.details.verification.passed).toBe(true);
		expect(repair.terminate).toBe(true);
		const log = JSON.parse(
			readFileSync(join(outputDir, "verification-log.json"), "utf8"),
		);
		expect(
			log.map(
				(record: { verification: { caseId: string } }) =>
					record.verification.caseId,
			),
		).toEqual(["leading_zero", "leading_zero"]);
	});

	it.each([
		{ label: "wrong output", code: failing, error: null },
		{
			label: "runtime error",
			code: "def clean_csv(:\n    return ''\n",
			error: "SyntaxError",
		},
	])(
		"generic feedback conceals case details for $label",
		async ({ code, error }) => {
			const outputDir = directory();
			const tool = createVerifiedSubmitTool({ outputDir, feedback: "generic" });
			const result = await tool.execute("submit-1", { code });
			const text = result.content
				.map((part) => (part.type === "text" ? part.text : ""))
				.join("\n");
			expect(text).toBe(
				"The submitted code did not pass the public verification check.\nCorrect the code using this test result and submit the complete Python module again.",
			);
			for (const detail of [
				PUBLIC_ORDER_CASE.id,
				PUBLIC_ORDER_CASE.input,
				PUBLIC_ORDER_CASE.expectedOutput,
				"Input CSV",
				"Expected output CSV",
				"Actual output CSV",
				"Execution error",
				"SyntaxError",
			]) {
				expect(text).not.toContain(detail);
			}
			expect(result.details.verification.input).toBe(PUBLIC_ORDER_CASE.input);
			expect(result.details.verification.expectedOutput).toBe(
				PUBLIC_ORDER_CASE.expectedOutput,
			);
			if (error) expect(result.details.verification.error).toContain(error);
			expect(
				JSON.parse(
					readFileSync(join(outputDir, "submission-01/verifier.json"), "utf8"),
				),
			).toEqual(result.details);
			expect(result.isError).toBe(true);
			expect(result.terminate).toBe(false);
		},
	);

	it("keeps declarations and the two-submission limit equal across feedback modes", async () => {
		const generic = createVerifiedSubmitTool({
			outputDir: directory(),
			feedback: "generic",
		});
		const counterexample = createVerifiedSubmitTool({
			outputDir: directory(),
			feedback: "counterexample",
		});
		expect(generic.description).toBe(counterexample.description);
		expect(generic.parameters).toEqual(counterexample.parameters);
		await generic.execute("submit-1", { code: failing });
		const result = await generic.execute("submit-2", { code: failing });
		expect(result.terminate).toBe(true);
		expect(result.isError).toBe(true);
		expect(result.details.decision).toBe("budget_exhausted");
		expect(JSON.stringify(result.content)).toContain("two-submission limit");
		expect(JSON.stringify(result.content)).not.toContain("Expected output CSV");
	});

	it("records a failed submission followed by a passing repair", async () => {
		const outputDir = directory();
		const tool = createVerifiedSubmitTool({ outputDir });
		await tool.execute("submit-1", { code: failing });
		const repaired = await tool.execute("submit-2", { code: correct });
		expect(repaired.terminate).toBe(true);
		expect(repaired.details.decision).toBe("verified");
		expect(repaired.details.submission).toBe(2);
		const log = JSON.parse(
			readFileSync(join(outputDir, "verification-log.json"), "utf8"),
		);
		expect(log.map((row: { decision: string }) => row.decision)).toEqual([
			"continue",
			"verified",
		]);
		expect(readFileSync(join(outputDir, "submission-01/code.py"), "utf8")).toBe(
			failing,
		);
		expect(readFileSync(join(outputDir, "submission-02/code.py"), "utf8")).toBe(
			correct,
		);
	});

	it("keeps public-case success distinct from the independent eighteen-case assessment", async () => {
		const outputDir = directory();
		const losesLeadingZeros = correct.replace(
			"writer.writerow([oid, customer, amount_cent_clean])",
			"writer.writerow([str(int(oid)) if oid.isdigit() else oid, customer, amount_cent_clean])",
		);
		expect(losesLeadingZeros).not.toBe(correct);
		const result = await createVerifiedSubmitTool({ outputDir }).execute(
			"submit-1",
			{ code: losesLeadingZeros },
		);
		expect(result.details.verification.passed).toBe(true);
		expect(result.terminate).toBe(true);
		const score = spawnSync(
			"python3",
			[resolve("score.py"), join(outputDir, "solution.py")],
			{
				cwd: outputDir,
				encoding: "utf8",
				timeout: 10000,
				env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
			},
		);
		expect(score.error).toBeUndefined();
		expect(score.status).toBe(1);
		const report = JSON.parse(score.stdout);
		expect(report.total).toBe(18);
		expect(report.passed).toBeLessThan(18);
		expect(
			report.results.find((item: { id: string }) => item.id === "leading_zero")
				.passed,
		).toBe(false);
		expect(JSON.stringify(result.content)).not.toContain("leading_zero");
	});

	it("stops after two failed submissions and leaves the failure explicit", async () => {
		const outputDir = directory();
		const tool = createVerifiedSubmitTool({ outputDir });
		await tool.execute("submit-1", { code: failing });
		const exhausted = await tool.execute("submit-2", { code: failing });
		expect(exhausted.terminate).toBe(true);
		expect(exhausted.isError).toBe(true);
		expect(exhausted.details.decision).toBe("budget_exhausted");
		expect(JSON.stringify(exhausted.content)).toContain(
			"task remains unverified",
		);
		const ignored = await tool.execute("submit-3", { code: correct });
		expect(ignored.details.submission).toBe(2);
		expect(ignored.details.decision).toBe("budget_exhausted");
		expect(readFileSync(join(outputDir, "solution.py"), "utf8")).toBe(failing);
		expect(
			JSON.parse(
				readFileSync(join(outputDir, "verification-log.json"), "utf8"),
			),
		).toHaveLength(2);
	});

	it("reports invalid Python as executable feedback", async () => {
		const result = await createVerifiedSubmitTool({
			outputDir: directory(),
		}).execute("submit-1", {
			code: "def clean_csv(:\n    return ''\n",
		});
		expect(result.details.verification.status).toBe("runtime_error");
		expect(result.details.verification.error).toContain("SyntaxError");
		expect(result.terminate).toBe(false);
	});

	it("reports a non-string result without marking the task complete", async () => {
		const result = await createVerifiedSubmitTool({
			outputDir: directory(),
		}).execute("submit-1", {
			code: "def clean_csv(text):\n    return 42\n",
		});
		expect(result.details.verification.status).toBe("invalid_output");
		expect(result.details.verification.error).toContain("must return a string");
		expect(result.terminate).toBe(false);
	});

	it("turns a short execution timeout into feedback", async () => {
		const result = await createVerifiedSubmitTool({
			outputDir: directory(),
			timeoutMs: 100,
		}).execute("submit-1", {
			code: "def clean_csv(text):\n    while True: pass\n",
		});
		expect(result.details.verification.status).toBe("timeout");
		expect(result.details.verification.error).toContain("100 ms");
		expect(result.isError).toBe(true);
		expect(result.terminate).toBe(false);
	});

	it("baseline saves and stops without running Python", async () => {
		const result = await createVerifiedSubmitTool({
			outputDir: directory(),
			verification: "disabled",
			pythonBinary: "not-a-real-python-command",
		}).execute("submit-1", { code: failing });
		expect(result.details.decision).toBe("saved_unverified");
		expect(result.details.verification.status).toBe("not_checked");
		expect(result.details.verification.passed).toBeNull();
		expect(result.isError).not.toBe(true);
		expect(result.terminate).toBe(true);
		expect(result.content).toEqual([{ type: "text", text: "Solution saved." }]);
	});

	it("does not expose inherited API credentials to the Python candidate", async () => {
		const previous = process.env.PI_GATE_TEST_SECRET;
		process.env.PI_GATE_TEST_SECRET = "test-secret-not-a-real-key";
		try {
			const code = `import os\ndef clean_csv(text):\n    assert 'PI_GATE_TEST_SECRET' not in os.environ\n    return ${JSON.stringify(PUBLIC_ORDER_CASE.expectedOutput)}\n`;
			const result = await createVerifiedSubmitTool({
				outputDir: directory(),
			}).execute("submit-1", { code });
			expect(result.details.verification.passed).toBe(true);
		} finally {
			if (previous === undefined) delete process.env.PI_GATE_TEST_SECRET;
			else process.env.PI_GATE_TEST_SECRET = previous;
		}
	});
});

const model: Model<"openai-completions"> = {
	id: "gate-mechanism-fixture",
	name: "gate-mechanism-fixture",
	api: "openai-completions",
	provider: "fixture",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 4096,
};

describe("verification controls the real Pi loop", () => {
	it("ends the normal path after one model call", async () => {
		const events: AgentEvent[] = [];
		let calls = 0;
		const provider = replayPrograms([correct], () => calls++);
		await runAgentLoop(
			[{ role: "user", content: "Submit the CSV cleaner.", timestamp: 0 }],
			{
				messages: [],
				tools: [createVerifiedSubmitTool({ outputDir: directory() })],
			},
			{ model, convertToLlm },
			(event) => {
				events.push(event);
			},
			undefined,
			provider,
		);
		expect(calls).toBe(1);
		expect(
			events.filter((event) => event.type === "tool_execution_end"),
		).toHaveLength(1);
		expect(events.at(-1)?.type).toBe("agent_end");
	});

	it("uses verification feedback to run one repair turn and then stops", async () => {
		const events: AgentEvent[] = [];
		let calls = 0;
		const baseProvider = replayPrograms([failing, correct], () => calls++);
		const provider: StreamFn = (activeModel, context, options) => {
			if (calls === 1) {
				const result = context.messages.findLast(
					(message) => message.role === "toolResult",
				);
				expect(result?.role).toBe("toolResult");
				if (result?.role === "toolResult") {
					expect(result.isError).toBe(true);
					expect(JSON.stringify(result.content)).toContain(
						"Expected output CSV",
					);
				}
			}
			return baseProvider(activeModel, context, options);
		};
		await runAgentLoop(
			[{ role: "user", content: "Submit the CSV cleaner.", timestamp: 0 }],
			{
				messages: [],
				tools: [createVerifiedSubmitTool({ outputDir: directory() })],
			},
			{ model, convertToLlm },
			(event) => {
				events.push(event);
			},
			undefined,
			provider,
		);
		expect(calls).toBe(2);
		expect(
			events.filter((event) => event.type === "tool_execution_end"),
		).toHaveLength(2);
		expect(events.at(-1)?.type).toBe("agent_end");
	});
});

function replayPrograms(programs: string[], onCall: () => void): StreamFn {
	let next = 0;
	return () => {
		const code = programs[next++];
		if (code === undefined)
			throw new Error("Unexpected additional model request");
		onCall();
		const response: AssistantMessage = {
			role: "assistant",
			api: "openai-completions",
			provider: "fixture",
			model: model.id,
			content: [
				{
					type: "toolCall",
					id: `submit-${next}`,
					name: "submit_code",
					arguments: { code },
				},
			],
			stopReason: "toolUse",
			timestamp: next,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
		const stream = createAssistantMessageEventStream();
		stream.push({ type: "done", reason: "toolUse", message: response });
		return stream;
	};
}
