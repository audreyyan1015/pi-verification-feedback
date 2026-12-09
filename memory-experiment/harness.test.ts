// Offline checks for real Pi compaction routing; provider output is explicitly a fixture.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Model,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, it } from "../pi/node_modules/vitest/dist/index.js";
import { compact, prepareCompaction } from "../pi/packages/coding-agent/src/core/compaction/compaction.ts";
import { convertToLlm } from "../pi/packages/coding-agent/src/core/messages.ts";
import { SessionManager } from "../pi/packages/coding-agent/src/core/session-manager.ts";
import { applyConstraintMemory, CONSTRAINT_MEMORY_TYPE, captureLatestRequirements } from "./constraint-memory.ts";
import { createTaskFixture, INITIAL_REQUEST } from "./tasks.ts";

it("records the real summary requests and restores source requirements after compaction", async () => {
	const fixture = createTaskFixture(resolve("evidence/offline/task-data"), "long");
	const manager = SessionManager.inMemory();
	manager.appendMessage(fixture.messages[0]);
	const snapshot = captureLatestRequirements(manager.getBranch());
	manager.appendCustomEntry(CONSTRAINT_MEMORY_TYPE, snapshot);
	for (const message of fixture.messages.slice(1)) manager.appendMessage(message);
	const normal = manager.buildSessionContext().messages;
	expect(applyConstraintMemory(normal, manager.getBranch())).toBe(normal);
	const prep = prepareCompaction(manager.getBranch(), { enabled: true, reserveTokens: 4096, keepRecentTokens: 500 });
	if (!prep) throw new Error("No compaction preparation");
	const requests: TranscriptContext[] = [];
	const model: Model<"openai-completions"> = {
		id: "offline-fixture",
		name: "offline-fixture",
		provider: "fixture",
		api: "openai-completions",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		contextWindow: 131072,
		maxTokens: 4096,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	const provider: StreamFn = (_model, context) => {
		requests.push(structuredClone(context));
		const stream = createAssistantMessageEventStream();
		const response: AssistantMessage = {
			role: "assistant",
			api: "openai-completions",
			provider: "fixture",
			model: "offline-fixture",
			content: [{ type: "text", text: "OFFLINE FIXTURE SUMMARY — verifies persistence and routing only." }],
			stopReason: "stop",
			timestamp: 0,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
		stream.push({ type: "done", reason: "stop", message: response });
		return stream;
	};
	const result = await compact(prep, model, undefined, undefined, undefined, undefined, "off", provider);
	expect(JSON.stringify(requests)).toContain(INITIAL_REQUEST.slice(0, 30));
	manager.appendCompaction(result.summary, result.firstKeptEntryId, result.tokensBefore, result.details);
	const compacted = manager.buildSessionContext().messages;
	const restored = applyConstraintMemory(compacted, manager.getBranch());
	expect(JSON.stringify(compacted)).not.toContain(INITIAL_REQUEST.slice(0, 30));
	expect(JSON.stringify(convertToLlm(restored))).toContain(INITIAL_REQUEST.slice(0, 30));
	expect(restored.length).toBe(compacted.length + 1);
	mkdirSync("evidence/offline", { recursive: true });
	writeFileSync(
		"evidence/offline/routing.json",
		JSON.stringify(
			{
				label: "offline-mechanism-test",
				notCapabilityEvidence: true,
				historyMessages: normal.length,
				tokensBefore: prep.tokensBefore,
				summaryCalls: requests.length,
				firstKeptEntryId: prep.firstKeptEntryId,
				isSplitTurn: prep.isSplitTurn,
				summaryRequestContainsOriginalRequirements: true,
				compactedContainsOriginalRequirements: false,
				restoredContainsOriginalRequirements: true,
			},
			null,
			2,
		),
	);
	writeFileSync(
		"evidence/offline/preparation.json",
		JSON.stringify(
			{
				...prep,
				fileOps: { read: [...prep.fileOps.read], written: [...prep.fileOps.written], edited: [...prep.fileOps.edited] },
			},
			null,
			2,
		),
	);
});
