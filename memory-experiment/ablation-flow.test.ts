// Three fixed failures x three feedback conditions x three independent continuations.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	type AgentEvent,
	type AgentMessage,
	runAgentLoopContinue,
	type StreamFn,
} from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Model,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import { expect, it } from "../pi/node_modules/vitest/dist/index.js";
import { convertToLlm } from "../pi/packages/coding-agent/src/core/messages.ts";
import { type AblationCase, cases } from "./ablation-cases.ts";
import {
	createVerifiedSubmitTool,
	type SubmissionRecord,
} from "./verification-gate.ts";

const CONDITIONS = ["none", "generic", "counterexample"] as const;
type Condition = (typeof CONDITIONS)[number];
const REPEATS = 3;
const MAX_LIVE_PER_GROUP = 2;
const MAX_LIVE_TOTAL = 36;
interface Configuration {
	id: string;
	baseUrl: string;
	api?: "openai-completions" | "openai-responses";
	contextWindow: number;
	maxTokens: number;
	temperature: number;
	apiKeyEnv: string;
}
interface TokenUsage {
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	totalTokens: number;
}
interface CallRecord {
	number: number;
	origin: "recorded_reply_replay" | "injected_reply_replay" | "live";
	status: string;
	requestSha256: string;
	responseSha256?: string;
	usage?: TokenUsage;
	error?: string;
}
interface Score {
	passed: number;
	total: number;
	success: boolean;
	results: { id: string; passed: boolean }[];
}
interface ScoreSummary {
	passed: number;
	total: number;
	success: boolean;
	failedIds: string[];
}
interface GroupResult {
	id: string;
	caseId: string;
	condition: Condition;
	repeat: number;
	status: string;
	provenance: AblationCase["provenance"];
	initialInputSha256: string;
	firstReplySha256: string;
	firstCodeSha256: string;
	initialProviderInputSha256?: string;
	first: ScoreSummary;
	final: ScoreSummary | null;
	submissions: number;
	repairSubmissions: number;
	liveCalls: number;
	usage: TokenUsage;
	gateDecision?: SubmissionRecord["decision"];
	publicChecks: { submission: number; status: string; decision: string }[];
	error?: string;
}
function save(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2));
}
function hash(value: unknown): string {
	return createHash("sha256")
		.update(typeof value === "string" ? value : JSON.stringify(value))
		.digest("hex");
}
function emptyUsage(): TokenUsage {
	return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, totalTokens: 0 };
}
function sumUsage(values: TokenUsage[]): TokenUsage {
	return values.reduce(
		(total, value) => ({
			input: total.input + value.input,
			cacheRead: total.cacheRead + value.cacheRead,
			cacheWrite: total.cacheWrite + value.cacheWrite,
			output: total.output + value.output,
			totalTokens: total.totalTokens + value.totalTokens,
		}),
		emptyUsage(),
	);
}
function scoreCode(path: string, output: string): ScoreSummary {
	const process = spawnSync(
		"python3",
		[resolve("score.py"), path, "--output", output],
		{ encoding: "utf8", timeout: 120000 },
	);
	if (process.error || (process.status !== 0 && process.status !== 1))
		throw (
			process.error ??
			new Error(`Scorer exited ${process.status}: ${process.stderr}`)
		);
	const score = JSON.parse(readFileSync(output, "utf8")) as Score;
	return {
		passed: score.passed,
		total: score.total,
		success: score.success,
		failedIds: score.results
			.filter((item) => !item.passed)
			.map((item) => item.id),
	};
}
function sourceFixture() {
	return {
		request: JSON.parse(
			readFileSync(resolve("evidence/run-02/03-normal-request.json"), "utf8"),
		) as { model: string; context: TranscriptContext },
		reply: JSON.parse(
			readFileSync(resolve("evidence/run-02/03-normal-response.json"), "utf8"),
		) as AssistantMessage,
	};
}
function firstReply(
	item: AblationCase,
	source: AssistantMessage,
): AssistantMessage {
	const reply = structuredClone(source);
	const submission = reply.content.find(
		(part) => part.type === "toolCall" && part.name === "submit_code",
	);
	if (submission?.type !== "toolCall")
		throw new Error("Recorded response has no submit_code call");
	if (
		item.provenance === "observed_model_failure" &&
		submission.arguments.code !== item.code
	)
		throw new Error(
			"Observed failure must match the original provider response exactly",
		);
	submission.arguments.code = item.code;
	return reply;
}
// The visible context, its saved request, and the context sent to completeSimple all omit verifier details.
function convertWithoutDetails(
	messages: AgentMessage[],
): TranscriptContext["messages"] {
	return convertToLlm(messages).map((message) => {
		if (message.role !== "toolResult") return message;
		const { details: _details, ...visible } = message;
		return visible;
	});
}
it("keeps fixed replies and removes verifier details from model-visible tool results", () => {
	const source = sourceFixture();
	expect(cases).toHaveLength(3);
	for (const item of cases) {
		const one = firstReply(item, source.reply);
		expect(hash(one)).toBe(hash(firstReply(item, source.reply)));
		if (item.provenance === "observed_model_failure")
			expect(hash(one)).toBe(hash(source.reply));
	}
	const converted = convertWithoutDetails([
		{
			role: "toolResult",
			toolCallId: "check",
			toolName: "submit_code",
			isError: true,
			content: [{ type: "text", text: "Submission failed. Try again." }],
			details: { hiddenVerifierMarker: "KEEP_OUT_OF_MODEL_CONTEXT" },
			timestamp: 0,
		},
	]);
	expect(JSON.stringify(converted)).not.toContain("KEEP_OUT_OF_MODEL_CONTEXT");
	expect(JSON.stringify(converted)).toContain("Submission failed. Try again.");
});

it.skipIf(process.env.PI_EXPERIMENT_ABLATION !== "1")(
	"compares three feedback conditions for three failures with three repetitions",
	async () => {
		const outputRoot = resolve(
			process.env.PI_EXPERIMENT_ABLATION_OUTPUT ?? "evidence/ablation-run01",
		);
		if (
			existsSync(join(outputRoot, "protocol.json")) ||
			existsSync(join(outputRoot, "results.json"))
		)
			throw new Error(
				"Output already contains an experiment; choose a new directory to preserve all previous outcomes",
			);
		mkdirSync(outputRoot, { recursive: true });
		const config = JSON.parse(
			readFileSync(
				process.env.PI_EXPERIMENT_CONFIG ?? "model-config.json",
				"utf8",
			),
		) as Configuration;
		const endpoint = new URL(config.baseUrl);
		if (
			endpoint.origin !== "https://api.openai.com" ||
			endpoint.pathname.replace(/\/$/u, "") !== "/v1" ||
			endpoint.username ||
			endpoint.password ||
			endpoint.search ||
			endpoint.hash
		)
			throw new Error(
				"Ablation requires the standard https://api.openai.com/v1 endpoint",
			);
		if (config.temperature !== 0)
			throw new Error("The predeclared ablation fixes temperature to zero");
		const apiKey = process.env[config.apiKeyEnv];
		if (!apiKey) throw new Error(`Missing ${config.apiKeyEnv}`);
		const source = sourceFixture();
		if (source.request.model !== config.id || source.reply.model !== config.id)
			throw new Error("Model must match the recorded failure model");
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
		const coreIndex = resolve(
			process.env.PI_EXPERIMENT_CORE_INDEX ??
				"../pi/packages/agent/src/index.ts",
		);
		const coreLoop = join(dirname(coreIndex), "agent-loop.ts");
		const initialInputSha256 = hash(source.request.context.messages);
		const commonVisibleInputSha256 = hash(
			convertWithoutDetails(source.request.context.messages),
		);
		const prepared = cases.map((item) => ({
			item,
			reply: firstReply(item, source.reply),
		}));
		const protocol = {
			model: config.id,
			api: model.api,
			baseUrl: config.baseUrl,
			temperature: config.temperature,
			maxTokens: config.maxTokens,
			repeats: REPEATS,
			conditions: CONDITIONS,
			groups: cases.length * REPEATS * CONDITIONS.length,
			maxSubmissionsPerGroup: 2,
			maxLiveCallsPerGroup: MAX_LIVE_PER_GROUP,
			maxLiveCallsTotal: MAX_LIVE_TOTAL,
			concurrency: 3,
			commonInputSource: "evidence/run-02/03-normal-request.json",
			initialInputSha256,
			commonVisibleInputSha256,
			coreIndex,
			coreLoop,
			coreLoopSha256: hash(readFileSync(coreLoop, "utf8")),
			sourceSha256: Object.fromEntries(
				[
					"verification-gate.ts",
					"ablation-cases.ts",
					"ablation-flow.test.ts",
					"score.py",
				].map((file) => [file, hash(readFileSync(resolve(file), "utf8"))]),
			),
			detailsPolicy:
				"Remove details from every model-visible toolResult; retain full details in events and verification logs",
			repetitionPolicy:
				"Independent continuations from the same fixed failure at temperature zero; not independent task samples",
			denominatorPolicy:
				"Nine planned runs per condition; errors and missing repairs remain in the denominator and count as zero successes",
			overwritePolicy:
				"Never reuse an output directory or resample a failure automatically",
			cases: prepared.map(({ item, reply }) => ({
				id: item.id,
				label: item.label,
				provenance: item.provenance,
				sourcePath: item.sourcePath,
				mutationDescription: item.mutationDescription,
				publicCase: item.publicCase,
				firstCodeSha256: hash(item.code),
				firstReplySha256: hash(reply),
				firstReplyOrigin:
					item.provenance === "observed_model_failure"
						? "recorded_reply_replay"
						: "injected_reply_replay",
			})),
		};
		save(join(outputRoot, "protocol.json"), protocol);
		const firstScores = new Map<string, ScoreSummary>();
		for (const { item, reply } of prepared) {
			const fixtureDir = join(outputRoot, "initial", item.id);
			mkdirSync(fixtureDir, { recursive: true });
			writeFileSync(join(fixtureDir, "code.py"), item.code);
			save(join(fixtureDir, "first-reply.json"), {
				origin:
					item.provenance === "observed_model_failure"
						? "recorded_reply_replay"
						: "injected_reply_replay",
				provenance: item.provenance,
				response: reply,
			});
			const score = scoreCode(
				join(fixtureDir, "code.py"),
				join(fixtureDir, "score.json"),
			);
			if (score.success)
				throw new Error(
					`Failure fixture unexpectedly passes all checks: ${item.id}`,
				);
			firstScores.set(item.id, score);
		}
		const jobs = prepared.flatMap(({ item, reply }) =>
			Array.from({ length: REPEATS }, (_, index) =>
				CONDITIONS.map((condition) => ({
					item,
					reply,
					condition,
					repeat: index + 1,
					id: `${item.id}/repeat-${String(index + 1).padStart(2, "0")}/${condition}`,
				})),
			).flat(),
		);
		const results: Record<string, GroupResult> = {};
		let liveCalls = 0;
		function writeSummary(status: string): void {
			const rows = Object.values(results);
			const byCondition = Object.fromEntries(
				CONDITIONS.map((condition) => {
					const selected = rows.filter((row) => row.condition === condition);
					const taskSuccesses = selected.filter(
						(row) => row.status === "completed" && row.final?.success,
					).length;
					return [
						condition,
						{
							plannedRuns: cases.length * REPEATS,
							recordedRuns: selected.length,
							taskSuccesses,
							taskSuccessRate: taskSuccesses / (cases.length * REPEATS),
							errorRuns: selected.filter(
								(row) =>
									!["completed", "ended_without_verified_submission"].includes(
										row.status,
									),
							).length,
							publicCheckSuccesses: selected.filter(
								(row) => row.gateDecision === "verified",
							).length,
							liveCalls: selected.reduce((sum, row) => sum + row.liveCalls, 0),
							repairSubmissions: selected.reduce(
								(sum, row) => sum + row.repairSubmissions,
								0,
							),
							firstScores: selected.map((row) => row.first.passed),
							finalScores: selected.map((row) => row.final?.passed ?? null),
							failedRuns: selected
								.filter(
									(row) => !(row.status === "completed" && row.final?.success),
								)
								.map((row) => ({
									id: row.id,
									status: row.status,
									failedIds: row.final?.failedIds ?? [],
									error: row.error,
								})),
							usage: sumUsage(selected.map((row) => row.usage)),
						},
					];
				}),
			);
			const byCase = Object.fromEntries(
				cases.map((item) => [
					item.id,
					Object.fromEntries(
						CONDITIONS.map((condition) => {
							const selected = rows.filter(
								(row) => row.caseId === item.id && row.condition === condition,
							);
							return [
								condition,
								{
									plannedRuns: REPEATS,
									recordedRuns: selected.length,
									taskSuccesses: selected.filter(
										(row) => row.status === "completed" && row.final?.success,
									).length,
									finalScores: selected.map((row) => row.final?.passed ?? null),
									repairSubmissions: selected.map(
										(row) => row.repairSubmissions,
									),
								},
							];
						}),
					),
				]),
			);
			save(join(outputRoot, "results.json"), results);
			save(join(outputRoot, "summary.json"), {
				status,
				expectedGroups: jobs.length,
				recordedGroups: rows.length,
				liveCalls,
				byCondition,
				byCase,
				usage: sumUsage(rows.map((row) => row.usage)),
			});
		}
		writeSummary("running");
		let nextJob = 0;
		async function worker(): Promise<void> {
			while (nextJob < jobs.length) {
				const job = jobs[nextJob++];
				const directory = join(outputRoot, job.id);
				mkdirSync(directory, { recursive: true });
				const calls: CallRecord[] = [];
				const events: AgentEvent[] = [];
				let failureKind: string | undefined;
				const signal = AbortSignal.timeout(300000);
				const row: GroupResult = {
					id: job.id,
					caseId: job.item.id,
					condition: job.condition,
					repeat: job.repeat,
					status: "started",
					provenance: job.item.provenance,
					initialInputSha256,
					firstReplySha256: hash(job.reply),
					firstCodeSha256: hash(job.item.code),
					first: firstScores.get(job.item.id) as ScoreSummary,
					final: null,
					submissions: 0,
					repairSubmissions: 0,
					liveCalls: 0,
					usage: emptyUsage(),
					publicChecks: [],
				};
				save(join(directory, "input.json"), {
					messages: source.request.context.messages,
					initialInputSha256,
					firstReplySha256: row.firstReplySha256,
					firstCodeSha256: row.firstCodeSha256,
					provenance: job.item.provenance,
					mutationDescription: job.item.mutationDescription,
				});
				const provider: StreamFn = async (activeModel, context, options) => {
					const replay = calls.length === 0;
					if (!replay && job.condition === "none")
						throw new Error("The no-feedback condition unexpectedly continued");
					if (
						!replay &&
						(row.liveCalls >= MAX_LIVE_PER_GROUP || liveCalls >= MAX_LIVE_TOTAL)
					) {
						failureKind = "live_call_limit";
						throw new Error("Predeclared live-call limit reached");
					}
					const origin = replay
						? job.item.provenance === "observed_model_failure"
							? "recorded_reply_replay"
							: "injected_reply_replay"
						: "live";
					const call: CallRecord = {
						number: calls.length + 1,
						origin,
						status: "started",
						requestSha256: hash(context.messages),
					};
					calls.push(call);
					if (replay) row.initialProviderInputSha256 = call.requestSha256;
					const prefix = join(
						directory,
						`${String(call.number).padStart(2, "0")}-${origin}`,
					);
					save(`${prefix}-request.json`, {
						origin,
						model: activeModel.id,
						api: activeModel.api,
						temperature: config.temperature,
						context,
					});
					save(join(directory, "calls.json"), calls);
					try {
						for (const message of context.messages)
							if (message.role === "toolResult" && "details" in message)
								throw new Error(
									"Verifier details reached model-visible context",
								);
						if (!replay && job.condition === "generic") {
							const latest = context.messages.findLast(
								(message) => message.role === "toolResult",
							);
							const text = JSON.stringify(latest?.content);
							if (
								text.includes("Input CSV:") ||
								text.includes("Expected output CSV:") ||
								text.includes(job.item.publicCase.id)
							)
								throw new Error(
									"Generic feedback disclosed public counterexample details",
								);
						}
						let response: AssistantMessage;
						if (replay) response = structuredClone(job.reply);
						else {
							row.liveCalls++;
							liveCalls++;
							response = await completeSimple(activeModel, context, {
								...options,
								apiKey,
								temperature: config.temperature,
								maxTokens: config.maxTokens,
								maxRetries: 0,
								signal: AbortSignal.any([
									signal,
									options?.signal ?? signal,
									AbortSignal.timeout(120000),
								]),
								cacheRetention: "none",
							});
							call.usage = {
								input: response.usage.input,
								cacheRead: response.usage.cacheRead,
								cacheWrite: response.usage.cacheWrite,
								output: response.usage.output,
								totalTokens: response.usage.totalTokens,
							};
						}
						call.status = response.stopReason;
						call.responseSha256 = hash(response);
						save(`${prefix}-response.json`, { origin, response });
						save(join(directory, "calls.json"), calls);
						if (response.stopReason === "pending")
							throw new Error("Provider returned an unfinished response");
						const stream = createAssistantMessageEventStream();
						if (
							response.stopReason === "error" ||
							response.stopReason === "aborted"
						) {
							failureKind = `provider_${response.stopReason}`;
							stream.push({
								type: "error",
								reason: response.stopReason,
								error: response,
							});
						} else
							stream.push({
								type: "done",
								reason: response.stopReason,
								message: response,
							});
						return stream;
					} catch (error) {
						failureKind ??= "provider_exception";
						call.status = failureKind;
						call.error = error instanceof Error ? error.message : String(error);
						save(join(directory, "calls.json"), calls);
						throw error;
					}
				};
				try {
					const messages = await runAgentLoopContinue(
						{
							messages: structuredClone(source.request.context.messages),
							tools: [
								createVerifiedSubmitTool({
									outputDir: directory,
									verification:
										job.condition === "none" ? "disabled" : "enabled",
									publicCase: job.item.publicCase,
									feedback:
										job.condition === "generic" ? "generic" : "counterexample",
								}),
							],
						},
						{
							model,
							convertToLlm: convertWithoutDetails,
							apiKey,
							temperature: config.temperature,
							maxTokens: config.maxTokens,
						},
						(event) => {
							events.push(event);
							save(join(directory, "events.json"), events);
						},
						signal,
						provider,
					);
					save(join(directory, "messages.json"), messages);
					row.status = failureKind ?? "completed";
				} catch (error) {
					row.status = failureKind ?? "experiment_error";
					row.error = error instanceof Error ? error.message : String(error);
				}
				try {
					const recordPath = join(directory, "verification-log.json");
					const records = existsSync(recordPath)
						? (JSON.parse(
								readFileSync(recordPath, "utf8"),
							) as SubmissionRecord[])
						: [];
					row.submissions = records.length;
					row.repairSubmissions = Math.max(0, records.length - 1);
					row.gateDecision = records.at(-1)?.decision;
					row.publicChecks = records.map((record) => ({
						submission: record.submission,
						status: record.verification.status,
						decision: record.decision,
					}));
					if (row.status === "completed" && row.gateDecision === "continue")
						row.status = "ended_without_verified_submission";
					if (row.status === "completed" && !records.length)
						row.status = "no_submission";
					if (existsSync(join(directory, "solution.py")))
						row.final = scoreCode(
							join(directory, "solution.py"),
							join(directory, "score.json"),
						);
				} catch (error) {
					row.status = "scoring_or_record_error";
					row.error = error instanceof Error ? error.message : String(error);
				}
				row.usage = sumUsage(
					calls.flatMap((call) => (call.usage ? [call.usage] : [])),
				);
				save(join(directory, "events.json"), events);
				save(join(directory, "calls.json"), calls);
				save(join(directory, "result.json"), row);
				results[job.id] = row;
				writeSummary("running");
				console.log(
					`${job.id}: ${row.first.passed}/${row.first.total} -> ${row.final?.passed ?? "none"}/${row.final?.total ?? 18}; live=${row.liveCalls}; ${row.status}`,
				);
			}
		}
		await Promise.all([worker(), worker(), worker()]);
		const rows = Object.values(results);
		expect(rows).toHaveLength(jobs.length);
		for (const row of rows)
			expect(row.initialProviderInputSha256).toBe(commonVisibleInputSha256);
		for (const { item } of prepared)
			for (let repeat = 1; repeat <= REPEATS; repeat++) {
				const matched = rows.filter(
					(row) => row.caseId === item.id && row.repeat === repeat,
				);
				expect(new Set(matched.map((row) => row.firstReplySha256)).size).toBe(
					1,
				);
				expect(new Set(matched.map((row) => row.firstCodeSha256)).size).toBe(1);
			}
		expect(liveCalls).toBeLessThanOrEqual(MAX_LIVE_TOTAL);
		const failedInfrastructure = rows.some(
			(row) =>
				!["completed", "ended_without_verified_submission"].includes(
					row.status,
				),
		);
		writeSummary(failedInfrastructure ? "completed_with_errors" : "completed");
		save(join(outputRoot, "integrity.json"), {
			sameInputAcrossAllGroups: true,
			sameFirstReplyWithinEachCase: true,
			modelVisibleToolDetailsRemoved: true,
			realCallsCountedWithoutReplayUsage: true,
		});
	},
	1800000,
);
