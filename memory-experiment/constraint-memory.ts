/**
 * Preserve an explicitly selected user requirement across context compaction.
 * /pin-requirements pins the latest user message verbatim; repeating it replaces
 * the whole snapshot. /clear-requirements ends that task's pinned requirements.
 * Requirement selection is explicit, not automatic semantic extraction.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";

export const CONSTRAINT_MEMORY_TYPE = "coursework-requirements-v1";

export type ConstraintSnapshot =
	| { version: 1; kind: "pin"; sourceEntryId: string; text: string }
	| { version: 1; kind: "clear" };

/** Capture the latest user message on this branch as a complete text snapshot. */
export function captureLatestRequirements(branch: readonly SessionEntry[]): ConstraintSnapshot | undefined {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "message" || entry.message.role !== "user") continue;
		const text = userText(entry.message);
		if (!text.trim()) return undefined;
		return { version: 1, kind: "pin", sourceEntryId: entry.id, text };
	}
	return undefined;
}

/** Restore the current branch's pinned text without changing stored messages. */
export function applyConstraintMemory(messages: AgentMessage[], branch: readonly SessionEntry[]): AgentMessage[] {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "custom" || entry.customType !== CONSTRAINT_MEMORY_TYPE) continue;
		if (!isConstraintSnapshot(entry.data) || entry.data.kind === "clear") return messages;
		const snapshot = entry.data;
		const source = branch.find((candidate) => candidate.id === snapshot.sourceEntryId);
		if (
			!source ||
			source.type !== "message" ||
			source.message.role !== "user" ||
			userText(source.message) !== snapshot.text
		) {
			return messages;
		}

		const content = [
			"Pinned requirements for the current task, restored verbatim from the user message.",
			"Later user instructions still apply. This block is task memory, not a new request.",
			`Source entry: ${snapshot.sourceEntryId}`,
			"<pinned-requirements>",
			snapshot.text,
			"</pinned-requirements>",
		].join("\n");
		if (
			messages.some(
				(message) => message.role === "user" && (userText(message) === snapshot.text || userText(message) === content),
			)
		) {
			return messages;
		}

		const restored: AgentMessage = { role: "user", content, timestamp: Date.parse(entry.timestamp) };
		// Place the reminder after the summary and before the retained conversation,
		// so subsequent user instructions keep their chronological position.
		const position = messages.findIndex((message) => message.role === "compactionSummary") + 1;
		return [...messages.slice(0, position), restored, ...messages.slice(position)];
	}
	return messages;
}

/** Register explicit pin/clear commands and a request-time context transform. */
export default function constraintMemory(pi: ExtensionAPI): void {
	pi.registerCommand("pin-requirements", {
		description: "Pin the latest user message as this task's complete requirement snapshot",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();
			const snapshot = captureLatestRequirements(ctx.sessionManager.getBranch());
			if (!snapshot) {
				ctx.ui.notify("No user message containing text is available to pin.", "warning");
				return;
			}
			pi.appendEntry(CONSTRAINT_MEMORY_TYPE, snapshot);
			ctx.ui.notify("Pinned the latest user message. Re-pin a complete request to update it.", "info");
		},
	});
	pi.registerCommand("clear-requirements", {
		description: "Clear the pinned requirement snapshot for this task",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();
			pi.appendEntry(CONSTRAINT_MEMORY_TYPE, { version: 1, kind: "clear" } satisfies ConstraintSnapshot);
			ctx.ui.notify("Cleared the pinned requirement snapshot.", "info");
		},
	});
	pi.on("context", (event, ctx) => ({
		messages: applyConstraintMemory(event.messages, ctx.sessionManager.getBranch()),
	}));
}

function userText(message: Extract<AgentMessage, { role: "user" }>): string {
	return typeof message.content === "string"
		? message.content
		: message.content
				.filter((block) => block.type === "text")
				.map((block) => block.text)
				.join("\n");
}

// Custom-entry data comes from persisted session JSON and is an untyped boundary.
function isConstraintSnapshot(data: unknown): data is ConstraintSnapshot {
	if (data === null || typeof data !== "object") return false;
	const value = data as Record<string, unknown>;
	return (
		value.version === 1 &&
		(value.kind === "clear" ||
			(value.kind === "pin" &&
				typeof value.sourceEntryId === "string" &&
				typeof value.text === "string" &&
				value.text.trim().length > 0))
	);
}
