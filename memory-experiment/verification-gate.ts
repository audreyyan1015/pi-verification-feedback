// Check one public task constraint before submit_code can end the Pi agent loop.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";

export const PUBLIC_ORDER_CASE = {
	id: "last_position_order",
	input: "order_id,customer,amount_cent\nA,old,1\nB,b,2\nA,new,3\nC,c,4\n",
	expectedOutput: "order_id,customer,amount_cent\nB,b,2\nA,new,3\nC,c,4\n",
} as const;

export interface PublicVerificationCase {
	id: string;
	input: string;
	expectedOutput: string;
}

const submitSchema = obj({ code: str() });
const MAX_SUBMISSIONS = 2;

type VerificationStatus =
	| "passed"
	| "failed"
	| "runtime_error"
	| "invalid_output"
	| "timeout"
	| "not_checked";

export interface VerificationResult {
	caseId: string;
	status: VerificationStatus;
	passed: boolean | null;
	input: string;
	expectedOutput: string;
	actualOutput: string | null;
	error: string | null;
}

export interface SubmissionRecord {
	submission: number;
	verification: VerificationResult;
	decision: "continue" | "verified" | "budget_exhausted" | "saved_unverified";
}

export interface VerifiedSubmitOptions {
	outputDir: string;
	verification?: "enabled" | "disabled";
	publicCase?: PublicVerificationCase;
	feedback?: "counterexample" | "generic";
	timeoutMs?: number;
	pythonBinary?: string;
}

/** Create a two-submission tool whose public check determines whether the agent continues. */
export function createVerifiedSubmitTool(
	options: VerifiedSubmitOptions,
): AgentTool<typeof submitSchema, SubmissionRecord> {
	const outputDir = resolve(options.outputDir);
	const publicCase = options.publicCase ?? PUBLIC_ORDER_CASE;
	const records: SubmissionRecord[] = [];
	let finished: SubmissionRecord | undefined;
	mkdirSync(outputDir, { recursive: true });

	return {
		name: "submit_code",
		label: "Submit Python solution",
		description:
			"Save the final Python module implementing clean_csv(text: str) -> str.",
		parameters: submitSchema,
		executionMode: "sequential",
		async execute(
			_toolCallId,
			args,
		): Promise<AgentToolResult<SubmissionRecord>> {
			if (finished) {
				return {
					content: [
						{
							type: "text",
							text: "Submission is already closed. No additional code was accepted.",
						},
					],
					details: finished,
					isError: finished.decision === "budget_exhausted",
					terminate: true,
				};
			}

			const submission = records.length + 1;
			const submissionDir = join(
				outputDir,
				`submission-${String(submission).padStart(2, "0")}`,
			);
			mkdirSync(submissionDir, { recursive: true });
			const codePath = join(submissionDir, "code.py");
			writeFileSync(codePath, args.code);
			writeFileSync(join(outputDir, "solution.py"), args.code);

			const verification =
				options.verification === "disabled"
					? {
							caseId: publicCase.id,
							status: "not_checked" as const,
							passed: null,
							input: publicCase.input,
							expectedOutput: publicCase.expectedOutput,
							actualOutput: null,
							error: null,
						}
					: verifyOrderCase(
							codePath,
							publicCase,
							options.pythonBinary ?? "python3",
							options.timeoutMs ?? 3000,
						);
			const decision =
				verification.status === "not_checked"
					? "saved_unverified"
					: verification.passed
						? "verified"
						: submission >= MAX_SUBMISSIONS
							? "budget_exhausted"
							: "continue";
			const record: SubmissionRecord = { submission, verification, decision };
			records.push(record);
			writeFileSync(
				join(submissionDir, "verifier.json"),
				JSON.stringify(record, null, 2),
			);
			writeFileSync(
				join(outputDir, "verification-log.json"),
				JSON.stringify(records, null, 2),
			);
			if (decision !== "continue") finished = record;

			if (decision === "saved_unverified") {
				return {
					content: [{ type: "text", text: "Solution saved." }],
					details: record,
					terminate: true,
				};
			}
			if (decision === "verified") {
				return {
					content: [
						{
							type: "text",
							text: "The submitted code passed the public verification check.",
						},
					],
					details: record,
					terminate: true,
				};
			}

			const includeCounterexample = options.feedback !== "generic";
			const feedback = [
				"The submitted code did not pass the public verification check.",
				...(includeCounterexample
					? [
							"Input CSV:",
							verification.input,
							"Expected output CSV:",
							verification.expectedOutput,
							"Actual output CSV:",
							verification.actualOutput ?? "(no CSV output)",
							...(verification.error
								? [`Execution error: ${verification.error}`]
								: []),
						]
					: []),
				decision === "budget_exhausted"
					? "The two-submission limit has been reached. The task remains unverified; the run is stopped."
					: "Correct the code using this test result and submit the complete Python module again.",
			].join("\n");
			return {
				content: [{ type: "text", text: feedback }],
				details: record,
				isError: true,
				terminate: decision === "budget_exhausted",
			};
		},
	};
}

const VERIFIER_WORKER = `
import contextlib, csv, importlib.util, io, json, sys, traceback

case = json.load(sys.stdin)
captured = io.StringIO()
try:
    with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(captured):
        spec = importlib.util.spec_from_file_location("candidate", sys.argv[1])
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        output = module.clean_csv(case["input"])
    if not isinstance(output, str):
        result = {"status": "invalid_output", "output": None, "error": "clean_csv must return a string"}
    else:
        actual = list(csv.reader(io.StringIO(output, newline=""), strict=True))
        expected = list(csv.reader(io.StringIO(case["expectedOutput"], newline=""), strict=True))
        result = {"status": "passed" if actual == expected else "failed", "output": output, "error": None}
except Exception:
    result = {"status": "runtime_error", "output": None, "error": traceback.format_exc(limit=3)}
sys.stdout.write(json.dumps(result, ensure_ascii=False))
`;

function verifyOrderCase(
	codePath: string,
	publicCase: PublicVerificationCase,
	pythonBinary: string,
	timeoutMs: number,
): VerificationResult {
	const workDir = mkdtempSync(join(tmpdir(), "pi-public-verifier-"));
	const result: VerificationResult = {
		caseId: publicCase.id,
		status: "runtime_error",
		passed: false,
		input: publicCase.input,
		expectedOutput: publicCase.expectedOutput,
		actualOutput: null,
		error: null,
	};
	try {
		const allowedEnv = new Set([
			"PATH",
			"LANG",
			"LC_ALL",
			"SYSTEMROOT",
			"WINDIR",
			"TEMP",
			"TMP",
		]);
		const process = spawnSync(
			pythonBinary,
			["-I", "-c", VERIFIER_WORKER, codePath],
			{
				cwd: workDir,
				input: JSON.stringify(publicCase),
				encoding: "utf8",
				timeout: timeoutMs,
				maxBuffer: 1024 * 1024,
				env: Object.fromEntries(
					Object.entries(globalThis.process.env).filter(([key]) =>
						allowedEnv.has(key),
					),
				),
			},
		);
		if (process.error) {
			result.status =
				"code" in process.error && process.error.code === "ETIMEDOUT"
					? "timeout"
					: "runtime_error";
			result.error =
				result.status === "timeout"
					? `Execution exceeded ${timeoutMs} ms`
					: process.error.message;
			return result;
		}
		if (process.status !== 0) {
			result.error = `Python verifier exited ${process.status}: ${process.stderr.slice(0, 2000)}`;
			return result;
		}

		// The subprocess JSON is an untyped I/O boundary.
		const response: unknown = JSON.parse(process.stdout);
		if (!response || typeof response !== "object")
			throw new Error("Verifier returned an invalid JSON object");
		const fields = response as Record<string, unknown>;
		if (
			!["passed", "failed", "runtime_error", "invalid_output"].includes(
				String(fields.status),
			) ||
			(fields.output !== null && typeof fields.output !== "string") ||
			(fields.error !== null && typeof fields.error !== "string")
		) {
			throw new Error("Verifier response has an invalid shape");
		}
		result.status = fields.status as
			| "passed"
			| "failed"
			| "runtime_error"
			| "invalid_output";
		result.passed = result.status === "passed";
		result.actualOutput = fields.output as string | null;
		result.error = fields.error as string | null;
		return result;
	} catch (error) {
		result.error = error instanceof Error ? error.message : String(error);
		return result;
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}
