import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it } from "../pi/node_modules/vitest/dist/index.js";
import { SessionManager } from "../pi/packages/coding-agent/src/core/session-manager.ts";
import {
	applyConstraintMemory,
	CONSTRAINT_MEMORY_TYPE,
	type ConstraintSnapshot,
	captureLatestRequirements,
} from "./constraint-memory.ts";

const REQUIREMENTS = "重复订单保留最后一条。\n缺失值写成 NA。\n输出列固定为 id,name,amount。";

function appendUser(manager: SessionManager, content: string): string {
	return manager.appendMessage({ role: "user", content, timestamp: 1 });
}

function pin(manager: SessionManager): ConstraintSnapshot {
	const snapshot = captureLatestRequirements(manager.getBranch());
	if (!snapshot) throw new Error("Test setup has no requirement message");
	manager.appendCustomEntry(CONSTRAINT_MEMORY_TYPE, snapshot);
	return snapshot;
}

function compact(manager: SessionManager, summary = "Implement the CSV cleaner."): AgentMessage[] {
	const kept = appendUser(manager, "继续完成程序。");
	manager.appendCompaction(summary, kept, 2000);
	return manager.buildSessionContext().messages;
}

function text(messages: AgentMessage[]): string {
	return messages
		.map((message) => {
			if (message.role !== "user") return "";
			return typeof message.content === "string"
				? message.content
				: message.content
						.filter((block) => block.type === "text")
						.map((block) => block.text)
						.join("\n");
		})
		.join("\n");
}

describe("explicit requirement memory over real Pi session projection", () => {
	it("leaves context unchanged without a pinned snapshot", () => {
		const manager = SessionManager.inMemory();
		appendUser(manager, REQUIREMENTS);
		const messages = compact(manager);
		expect(applyConstraintMemory(messages, manager.getBranch())).toBe(messages);
	});

	it("captures the complete latest user text and restores it after compaction", () => {
		const manager = SessionManager.inMemory();
		const sourceEntryId = appendUser(manager, REQUIREMENTS);
		expect(pin(manager)).toEqual({ version: 1, kind: "pin", sourceEntryId, text: REQUIREMENTS });
		const messages = compact(manager);
		expect(text(messages)).not.toContain(REQUIREMENTS);
		const restored = applyConstraintMemory(messages, manager.getBranch());
		expect(restored.map((message) => message.role)).toEqual(["compactionSummary", "user", "user"]);
		expect(text(restored)).toContain(REQUIREMENTS);
		expect(text(restored)).toContain(`Source entry: ${sourceEntryId}`);
		expect(manager.buildSessionContext().messages).toEqual(messages);
	});

	it("does not duplicate a requirement that remains in the uncompressed context", () => {
		const manager = SessionManager.inMemory();
		appendUser(manager, REQUIREMENTS);
		pin(manager);
		const messages = manager.buildSessionContext().messages;
		expect(applyConstraintMemory(messages, manager.getBranch())).toBe(messages);
	});

	it("is idempotent when a context transform is applied twice", () => {
		const manager = SessionManager.inMemory();
		appendUser(manager, REQUIREMENTS);
		pin(manager);
		const once = applyConstraintMemory(compact(manager), manager.getBranch());
		expect(applyConstraintMemory(once, manager.getBranch())).toBe(once);
	});

	it("replaces the complete snapshot when the latest request is pinned again", () => {
		const manager = SessionManager.inMemory();
		appendUser(manager, REQUIREMENTS);
		pin(manager);
		compact(manager);
		const updated = "重复订单保留第一条。\n缺失值写成 NULL。\n输出列固定为 amount,id,name。";
		appendUser(manager, updated);
		pin(manager);
		const restored = applyConstraintMemory(compact(manager), manager.getBranch());
		expect(text(restored)).toContain(updated);
		expect(text(restored)).not.toContain(REQUIREMENTS);
	});

	it("respects an explicit clear event after compaction", () => {
		const manager = SessionManager.inMemory();
		appendUser(manager, REQUIREMENTS);
		pin(manager);
		compact(manager);
		manager.appendCustomEntry(CONSTRAINT_MEMORY_TYPE, { version: 1, kind: "clear" });
		const messages = compact(manager);
		expect(applyConstraintMemory(messages, manager.getBranch())).toBe(messages);
	});

	it("reads only the selected branch's snapshot", () => {
		const manager = SessionManager.inMemory();
		const root = appendUser(manager, REQUIREMENTS);
		pin(manager);
		const firstBranchLeaf = manager.getLeafId();
		manager.branch(root);
		appendUser(manager, "另一分支：输出 YAML。");
		pin(manager);
		expect(text(applyConstraintMemory(compact(manager), manager.getBranch()))).toContain("输出 YAML");
		if (!firstBranchLeaf) throw new Error("Test setup has no first branch");
		manager.branch(firstBranchLeaf);
		const firstBranch = applyConstraintMemory(compact(manager), manager.getBranch());
		expect(text(firstBranch)).toContain(REQUIREMENTS);
		expect(text(firstBranch)).not.toContain("输出 YAML");
	});

	it("restores the same requirement after repeated compaction and a session reload", () => {
		const manager = SessionManager.inMemory();
		appendUser(manager, REQUIREMENTS);
		pin(manager);
		compact(manager, "First summary.");
		compact(manager, "Second summary.");
		const header = manager.getHeader();
		if (!header) throw new Error("Test setup has no session header");
		const reloaded = SessionManager.inMemory(manager.getCwd(), undefined, [header, ...manager.getEntries()]);
		const messages = reloaded.buildSessionContext().messages;
		expect(text(messages)).not.toContain(REQUIREMENTS);
		expect(text(applyConstraintMemory(messages, reloaded.getBranch()))).toContain(REQUIREMENTS);
	});

	it("ignores a persisted snapshot whose text is not the cited user's original text", () => {
		const manager = SessionManager.inMemory();
		const sourceEntryId = appendUser(manager, REQUIREMENTS);
		manager.appendCustomEntry(CONSTRAINT_MEMORY_TYPE, {
			version: 1,
			kind: "pin",
			sourceEntryId,
			text: "A rewritten requirement that the user never supplied.",
		});
		const messages = compact(manager);
		expect(applyConstraintMemory(messages, manager.getBranch())).toBe(messages);
	});

	it("returns no snapshot when there is no textual user message", () => {
		expect(captureLatestRequirements(SessionManager.inMemory().getBranch())).toBeUndefined();
	});
});
