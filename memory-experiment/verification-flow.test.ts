// Replay observed first replies through Pi, then let verification trigger a real repair call.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	type AgentEvent,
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
import {
	createVerifiedSubmitTool,
	type SubmissionRecord,
} from "./verification-gate.ts";

interface Configuration {
	id: string;
	baseUrl: string;
	api?: "openai-completions" | "openai-responses";
	contextWindow: number;
	maxTokens: number;
	temperature: number;
	apiKeyEnv: string;
}

interface CallRecord {
	number: number;
	origin: "replay" | "live";
	status: string;
	requestSha256: string;
	responseSha256?: string;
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

function fixtures() {
	const request = JSON.parse(
		readFileSync(resolve("evidence/run-02/03-normal-request.json"), "utf8"),
	) as {
		model: string;
		context: TranscriptContext;
	};
	const normal = JSON.parse(
		readFileSync(resolve("evidence/run-01/03-normal-response.json"), "utf8"),
	) as AssistantMessage;
	const fault = JSON.parse(
		readFileSync(resolve("evidence/run-02/03-normal-response.json"), "utf8"),
	) as AssistantMessage;
	return { request, normal, fault };
}

it("has recorded submission replies and a shared continuation input", () => {
	const { request, normal, fault } = fixtures();
	expect(request.context.messages.at(-1)?.role).toBe("user");
	for (const [response, path] of [
		[normal, "evidence/run-01/normal/solution.py"],
		[fault, "evidence/run-02/normal/solution.py"],
	] as const) {
		expect(response.stopReason).toBe("toolUse");
		const call = response.content.find(
			(block) => block.type === "toolCall" && block.name === "submit_code",
		);
		expect(call?.type).toBe("toolCall");
		if (call?.type === "toolCall")
			expect(call.arguments.code).toBe(readFileSync(resolve(path), "utf8"));
	}
});

it.skipIf(process.env.PI_EXPERIMENT_VERIFY !== "1")(
	"runs normal, fault, and fixed submission paths with an identical fault/fixed first reply",
	async () => {
		const outputRoot = resolve(
			process.env.PI_EXPERIMENT_VERIFY_OUTPUT ?? "evidence/verification-flow",
		);
		mkdirSync(outputRoot, { recursive: true });
		const groups: Record<string, { status: string; [key: string]: unknown }> =
			{};
		let liveCalls = 0;
		try {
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
			) {
				throw new Error(
					"Verification flow requires the standard https://api.openai.com/v1 endpoint",
				);
			}
			const apiKey = process.env[config.apiKeyEnv];
			if (!apiKey) throw new Error(`Missing ${config.apiKeyEnv}`);
			const { request, normal, fault } = fixtures();
			if (
				request.model !== config.id ||
				normal.model !== config.id ||
				fault.model !== config.id
			) {
				throw new Error("Configured model must match the recorded model");
			}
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
			const inputSha256 = hash(request.context.messages);
			const firstReplies = { normal, fault, fixed: fault };
			const firstReplyHashes = Object.fromEntries(
				Object.entries(firstReplies).map(([name, reply]) => [
					name,
					hash(reply),
				]),
			);
			expect(firstReplyHashes.fault).toBe(firstReplyHashes.fixed);
			save(join(outputRoot, "protocol.json"), {
				model: config.id,
				api: model.api,
				temperature: config.temperature,
				maxTokens: config.maxTokens,
				maxLiveCalls: 2,
				commonInputSource: "evidence/run-02/03-normal-request.json",
				inputSha256,
				firstReplySources: {
					normal: "evidence/run-01/03-normal-response.json",
					fault: "evidence/run-02/03-normal-response.json",
					fixed: "evidence/run-02/03-normal-response.json",
				},
				firstReplyHashes,
				coreIndex,
				coreLoop,
				coreLoopSha256: hash(readFileSync(coreLoop, "utf8")),
				verification: {
					normal: "disabled",
					fault: "disabled",
					fixed: "enabled",
				},
				initialReplyMode:
					"Replay of recorded real provider responses; subsequent fixed-group requests are live",
			});
			const initialRequestHashes: Record<string, string> = {};
			for (const name of ["normal", "fault", "fixed"] as const) {
				const directory = join(outputRoot, name);
				mkdirSync(directory, { recursive: true });
				const events: AgentEvent[] = [];
				const calls: CallRecord[] = [];
				let failureKind: string | undefined;
				const signal = AbortSignal.timeout(300000);
				const firstReply = firstReplies[name];
				save(join(directory, "input.json"), {
					messages: request.context.messages,
					inputSha256,
					firstReplySha256: hash(firstReply),
				});
				const provider: StreamFn = async (activeModel, context, options) => {
					const origin = calls.length === 0 ? "replay" : "live";
					if (origin === "live" && name !== "fixed")
						throw new Error("Unverified submission unexpectedly continued");
					if (origin === "live" && liveCalls >= 2) {
						failureKind = "live_call_limit";
						throw new Error("Stopped at the two-live-call verification limit");
					}
					const call: CallRecord = {
						number: calls.length + 1,
						origin,
						status: "started",
						requestSha256: hash(context.messages),
					};
					calls.push(call);
					if (origin === "replay")
						initialRequestHashes[name] = call.requestSha256;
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
						let response: AssistantMessage;
						if (origin === "replay") {
							response = structuredClone(firstReply);
						} else {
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
						}
						call.status = response.stopReason;
						call.responseSha256 = hash(response);
						save(`${prefix}-response.json`, response);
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
						} else {
							stream.push({
								type: "done",
								reason: response.stopReason,
								message: response,
							});
						}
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
					const finalMessages = await runAgentLoopContinue(
						{
							messages: structuredClone(request.context.messages),
							tools: [
								createVerifiedSubmitTool({
									outputDir: directory,
									verification: name === "fixed" ? "enabled" : "disabled",
								}),
							],
						},
						{
							model,
							convertToLlm,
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
					save(join(directory, "messages.json"), finalMessages);
					const records = JSON.parse(
						readFileSync(join(directory, "verification-log.json"), "utf8"),
					) as SubmissionRecord[];
					const scoring = spawnSync(
						"python3",
						[
							resolve("score.py"),
							join(directory, "solution.py"),
							"--output",
							join(directory, "score.json"),
						],
						{ encoding: "utf8", timeout: 120000 },
					);
					writeFileSync(
						join(directory, "score-stdout.txt"),
						scoring.stdout ?? "",
					);
					writeFileSync(
						join(directory, "score-stderr.txt"),
						scoring.stderr ?? "",
					);
					if (scoring.error || (scoring.status !== 0 && scoring.status !== 1)) {
						failureKind = "scoring_error";
						throw scoring.error ?? new Error(`Scorer exited ${scoring.status}`);
					}
					const score = JSON.parse(
						readFileSync(join(directory, "score.json"), "utf8"),
					) as {
						passed: number;
						total: number;
						success: boolean;
					};
					groups[name] = {
						status:
							failureKind ??
							(records.at(-1)?.decision === "continue"
								? "ended_without_verified_submission"
								: "completed"),
						inputSha256,
						initialProviderInputSha256: initialRequestHashes[name],
						firstReplySha256: hash(firstReply),
						replayCalls: calls.filter((call) => call.origin === "replay")
							.length,
						liveCalls: calls.filter((call) => call.origin === "live").length,
						submissions: records.length,
						gateDecision: records.at(-1)?.decision,
						publicChecks: records.map((record) => ({
							submission: record.submission,
							status: record.verification.status,
							decision: record.decision,
						})),
						passed: score.passed,
						total: score.total,
						success: score.success,
					};
				} catch (error) {
					groups[name] = {
						status: failureKind ?? "experiment_error",
						inputSha256,
						firstReplySha256: hash(firstReply),
						error: error instanceof Error ? error.message : String(error),
						calls,
					};
				}
				save(join(directory, "events.json"), events);
				save(join(directory, "result.json"), groups[name]);
				save(join(outputRoot, "results.json"), groups);
			}
			expect(initialRequestHashes.normal).toBeDefined();
			expect(initialRequestHashes.fault).toBe(initialRequestHashes.normal);
			expect(initialRequestHashes.fixed).toBe(initialRequestHashes.fault);
			const faultReplay = readFileSync(
				join(outputRoot, "fault/01-replay-response.json"),
				"utf8",
			);
			const fixedReplay = readFileSync(
				join(outputRoot, "fixed/01-replay-response.json"),
				"utf8",
			);
			expect(hash(faultReplay)).toBe(hash(fixedReplay));
			expect(liveCalls).toBeLessThanOrEqual(2);
			save(join(outputRoot, "status.json"), {
				status: Object.values(groups).every(
					(group) => group.status === "completed",
				)
					? "completed"
					: "completed_with_errors",
				liveCalls,
				sameInitialProviderInput: true,
				sameFaultAndFixedFirstReply: true,
				groups,
			});
		} catch (error) {
			save(join(outputRoot, "status.json"), {
				status: "experiment_error",
				liveCalls,
				groups,
				error: error instanceof Error ? error.message : String(error),
			});
			throw error;
		}
	},
	600000,
);
