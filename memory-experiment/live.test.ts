// Runs real Pi compaction and continuation against a configured OpenAI-compatible endpoint.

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
import { createAssistantMessageEventStream, type Model } from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import { obj, str } from "@earendil-works/pi-schema";
import { expect, it } from "../pi/node_modules/vitest/dist/index.js";
import { compact, prepareCompaction } from "../pi/packages/coding-agent/src/core/compaction/compaction.ts";
import { convertToLlm } from "../pi/packages/coding-agent/src/core/messages.ts";
import { buildSessionContext, SessionManager } from "../pi/packages/coding-agent/src/core/session-manager.ts";
import { applyConstraintMemory, CONSTRAINT_MEMORY_TYPE, captureLatestRequirements } from "./constraint-memory.ts";
import { createTaskFixture } from "./tasks.ts";

interface Configuration {
	id: string;
	baseUrl: string;
	contextWindow: number;
	maxTokens: number;
	temperature: number;
	apiKeyEnv: string;
	api?: "openai-completions" | "openai-responses";
}
const live = process.env.PI_EXPERIMENT_LIVE === "1";
const artifactRoot = resolve(process.env.PI_EXPERIMENT_OUTPUT ?? "evidence/live");
function save(path: string, value: unknown) {
	mkdirSync(resolve(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2));
}
function digest(value: unknown) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

it.skipIf(!live)(
	"runs normal, compacted, and memory-restored continuations with real model responses",
	async () => {
		const config = JSON.parse(
			readFileSync(process.env.PI_EXPERIMENT_CONFIG ?? "model-config.json", "utf8"),
		) as Configuration;
		if (!config.id || !config.baseUrl || !Number.isFinite(config.contextWindow) || !Number.isFinite(config.maxTokens)) {
			throw new Error("Model configuration is incomplete");
		}
		const apiKey = process.env[config.apiKeyEnv];
		if (!apiKey) throw new Error(`Missing credential environment variable: ${config.apiKeyEnv}`);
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
		const calls: { phase: string; number: number; status: string }[] = [];
		let phase = "summary";
		const provider: StreamFn = async (activeModel, context, options) => {
			const stream = createAssistantMessageEventStream();
			const number = calls.length + 1;
			if (number > 10 || calls.filter((call) => call.phase === phase).length >= 2) {
				throw new Error(`Model-call budget exhausted for ${phase}`);
			}
			const call = { phase, number, status: "started" };
			calls.push(call);
			const prefix = join(artifactRoot, `${String(number).padStart(2, "0")}-${phase}`);
			// Never record request options: they can contain credentials or authentication headers.
			save(`${prefix}-request.json`, {
				model: activeModel.id,
				api: activeModel.api,
				temperature: config.temperature,
				context,
			});
			const response = await completeSimple(activeModel, context, {
				...options,
				apiKey,
				temperature: config.temperature,
				maxTokens: config.maxTokens,
				signal: options?.signal
					? AbortSignal.any([options.signal, AbortSignal.timeout(120000)])
					: AbortSignal.timeout(120000),
				cacheRetention: "none",
			});
			call.status = response.stopReason;
			save(`${prefix}-response.json`, response);
			save(join(artifactRoot, "calls.json"), calls);
			if (response.stopReason === "pending") throw new Error("Provider returned an unfinished response");
			if (response.stopReason === "error" || response.stopReason === "aborted") {
				stream.push({ type: "error", reason: response.stopReason, error: response });
			} else {
				stream.push({ type: "done", reason: response.stopReason, message: response });
			}
			return stream;
		};
		const fixture = createTaskFixture(
			join(artifactRoot, "task-data"),
			process.env.PI_EXPERIMENT_VARIANT === "short" ? "short" : "long",
		);
		const manager = SessionManager.inMemory(resolve("backend-work"));
		manager.appendMessage(fixture.messages[0]);
		manager.appendCustomEntry(CONSTRAINT_MEMORY_TYPE, captureLatestRequirements(manager.getBranch()));
		for (const message of fixture.messages.slice(1)) manager.appendMessage(message);
		const originalBranch = manager.getBranch();
		const requirements = originalBranch.find((entry) => entry.type === "message" && entry.message.role === "user");
		if (!requirements || requirements.type !== "message" || requirements.message.role !== "user")
			throw new Error("Missing initial user requirements");
		const normal = manager.buildSessionContext().messages;
		const settings = { enabled: true, reserveTokens: 4096, keepRecentTokens: 500 };
		const preparation = prepareCompaction(originalBranch, settings);
		if (!preparation) throw new Error("History is too short for compaction");
		save(join(artifactRoot, "protocol.json"), {
			baseline: "faac585884ae2c013a6b1400f3e9e77f10b34bac",
			config: { ...config, apiKeyEnv: config.apiKeyEnv },
			settings,
			historySha256: digest(originalBranch),
			finalPrompt: fixture.finalPrompt,
			groups: ["normal", "compacted", "repaired"],
		});
		save(join(artifactRoot, "history.json"), originalBranch);
		save(join(artifactRoot, "preparation.json"), {
			...preparation,
			fileOps: {
				read: [...preparation.fileOps.read],
				written: [...preparation.fileOps.written],
				edited: [...preparation.fileOps.edited],
			},
		});
		if (preparation.tokensBefore + config.maxTokens > config.contextWindow * 0.8)
			throw new Error("Full history does not fit the preregistered 80% context-window budget");
		const summary = await compact(
			preparation,
			model,
			apiKey,
			undefined,
			undefined,
			AbortSignal.timeout(180000),
			"off",
			provider,
		);
		save(join(artifactRoot, "compaction.json"), summary);
		manager.appendCompaction(
			summary.summary,
			summary.firstKeptEntryId,
			summary.tokensBefore,
			summary.details,
			false,
			summary.usage,
		);
		const compacted = manager.buildSessionContext().messages;
		// All three groups share the same history and same pre-compaction memory entry.
		// Only the repaired group's context transform makes that entry model-visible.
		const memoryBranch = [...manager.getBranch()];
		const repairedBranch = manager.getBranch();
		const groupResults: Record<string, unknown> = {};
		for (const name of ["normal", "compacted", "repaired"] as const) {
			phase = name;
			const directory = join(artifactRoot, name);
			mkdirSync(directory, { recursive: true });
			const schema = obj({ code: str() });
			let submissions = 0;
			const submit: AgentTool<typeof schema> = {
				name: "submit_code",
				label: "Submit Python solution",
				description: "Save the final Python module implementing clean_csv(text: str) -> str.",
				parameters: schema,
				async execute(_id, args) {
					submissions++;
					writeFileSync(join(directory, "solution.py"), args.code);
					return { content: [{ type: "text", text: "Solution saved." }], details: { saved: true }, terminate: true };
				},
			};
			const messages = structuredClone(name === "normal" ? normal : compacted);
			const transform =
				name === "repaired" ? async (input: AgentMessage[]) => applyConstraintMemory(input, repairedBranch) : undefined;
			save(join(directory, "input.json"), {
				messages,
				restored: transform ? await transform(messages) : messages,
				summarySha256: name === "normal" ? null : digest(summary.summary),
			});
			const events: AgentEvent[] = [];
			const controller = AbortSignal.timeout(180000);
			const finalMessages = await runAgentLoop(
				[{ role: "user", content: fixture.finalPrompt, timestamp: Date.now() }],
				{
					messages: [
						{
							role: "system",
							content:
								"You are a coding assistant. Complete the user task using Python standard library only. Submit the complete module with submit_code. The function must be clean_csv(text: str) -> str. Follow the requirements in the conversation.",
							timestamp: 0,
						},
						...messages,
					],
					tools: [submit],
				},
				{
					model,
					convertToLlm,
					transformContext: transform,
					apiKey,
					temperature: config.temperature,
					maxTokens: config.maxTokens,
				},
				(event) => {
					events.push(event);
				},
				controller,
				provider,
			);
			save(join(directory, "events.json"), events);
			save(join(directory, "messages.json"), finalMessages);
			if (submissions === 0) {
				const last = finalMessages.findLast((message) => message.role === "assistant");
				groupResults[name] = {
					status: "no_submission",
					stopReason: last?.stopReason,
					errorMessage: last?.errorMessage,
				};
			} else {
				const score = spawnSync(
					"python3",
					["score.py", join(directory, "solution.py"), "--output", join(directory, "score.json")],
					{ encoding: "utf8", timeout: 60000 },
				);
				if (score.error) throw score.error;
				groupResults[name] = JSON.parse(readFileSync(join(directory, "score.json"), "utf8"));
			}
			save(join(artifactRoot, "results.json"), groupResults);
		}
		expect(digest(compacted)).toBe(digest(buildSessionContext(memoryBranch).messages));
		save(join(artifactRoot, "status.json"), {
			status: "completed",
			groups: groupResults,
			requiresAnalysis:
				"Check actual summary omission and matching failing assertions before classifying a capability failure.",
		});
	},
	900000,
);
