import { watch, type FSWatcher } from "node:fs";
import { access, appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type CollaborationEvent = {
	time: string;
	from: "codex" | "claude-code" | "pi-agent" | "user";
	type:
		| "task_started"
		| "task_completed"
		| "review_requested"
		| "review_completed"
		| "blocked"
		| "decision_needed"
		| "conflict_detected"
		| "context_compaction_requested"
		| "pi_check_requested";
	summary: string;
	needs_pi_check: boolean;
	task_id?: string;
	files?: string[];
	verify?: string[];
	blockers?: string[];
	next?: string;
};

const PROTOCOL_FILES: Record<string, string> = {
	"README.md": `# AI Collaboration Protocol

This directory is the shared control plane for human-led collaboration between PI agent,
Codex, and Claude Code.

## Principle

Execution agents do not manage long history. PI agent curates state, checks completion,
and keeps the working context small.

## Roles

- User: final decision maker and scope owner.
- PI agent: context curator, completion checker, and protocol maintainer.
- Codex: implementation, debugging, test execution, and local verification.
- Claude Code: review, edge cases, alternate implementation paths, and selective implementation.

## Read Set

Execution agents should read these files before starting work:

- \`.agent-collab/mission.md\`
- \`.agent-collab/current-state.md\`
- \`.agent-collab/assignments.md\`
- \`.agent-collab/claims.md\`
- \`.agent-collab/decisions.md\`
- \`.agent-collab/handoff.md\`

Execution agents should not read \`.agent-collab/logs/\` unless PI agent or the user points
to a specific archived item.

## Event Contract

Append one JSON object per line to \`.agent-collab/events/pending.jsonl\`.
`,
	"mission.md": `# Mission

Updated: ${new Date().toISOString()}

## Goal

Define the current project goal here.

## Success Criteria

- Collaboration state can be resumed from short files, not full chat history.
- PI agent has an explicit trigger path for checks.
- Completion is judged from documented tasks, diffs, and verification results.

## Non-goals

- Do not require direct CLI/API control over Codex or Claude Code.
- Do not make every agent read full archived conversation logs.
`,
	"current-state.md": `# Current State

Updated: ${new Date().toISOString()}

## Summary

Collaboration protocol initialized. PI agent should curate this file as work progresses.

## Active Tasks

- Define the first task.

## Blockers

- None.

## Next Handoff

Pick a small task, claim files, implement, then run \`/pi-check <task-id>\`.
`,
	"assignments.md": `# Assignments

Updated: ${new Date().toISOString()}

## PI agent

- Owns context curation.
- Checks completion against \`checklist.md\`.
- Moves processed events from \`events/pending.jsonl\` to \`events/archive.jsonl\`.

## Codex

- Implements code changes, debugging, tests, and local verification.
- Writes concise handoffs and PI check events.

## Claude Code

- Reviews protocol compliance, diffs, edge cases, and alternate implementation paths.
`,
	"claims.md": `# Claims

Updated: ${new Date().toISOString()}

## Active Claims

- None.

## Rules

- Claim files before making non-trivial edits.
- Do not overwrite another active claim without user approval.
- If claims conflict, write a \`conflict_detected\` event and stop.
`,
	"decisions.md": `# Decisions

Updated: ${new Date().toISOString()}

## Accepted

- PI agent is the context curator and completion checker.
- Codex and Claude Code are execution and review agents.
- Collaboration is file-protocol-first, not runtime-orchestrator-first.

## Pending

- None.
`,
	"checklist.md": `# Checklist

Updated: ${new Date().toISOString()}

## Current Task

- [ ] Task is clearly described.
- [ ] Files are claimed before edits.
- [ ] Implementation or review result is documented.
- [ ] Verification was run or explicitly waived.
- [ ] PI agent processed pending events.
- [ ] Handoff names the next action.
`,
	"handoff.md": `# Handoff

Updated: ${new Date().toISOString()}

## Current Handoff

Protocol initialized.

## Next Action

Pick the first small task and run the full flow.
`,
};

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

async function initializeProtocol(cwd: string): Promise<string[]> {
	const root = join(cwd, ".agent-collab");
	const eventsDir = join(root, "events");
	const logsDir = join(root, "logs");
	await mkdir(eventsDir, { recursive: true });
	await mkdir(logsDir, { recursive: true });

	const created: string[] = [];
	for (const [fileName, content] of Object.entries(PROTOCOL_FILES)) {
		const path = join(root, fileName);
		if (await exists(path)) continue;
		await writeFile(path, content, "utf8");
		created.push(join(".agent-collab", fileName));
	}

	for (const fileName of ["pending.jsonl", "archive.jsonl"]) {
		const path = join(eventsDir, fileName);
		if (await exists(path)) continue;
		await writeFile(path, "", "utf8");
		created.push(join(".agent-collab", "events", fileName));
	}

	return created;
}

async function appendCollaborationEvent(cwd: string, event: CollaborationEvent): Promise<void> {
	const eventsDir = join(cwd, ".agent-collab", "events");
	await mkdir(eventsDir, { recursive: true });
	await appendFile(join(eventsDir, "pending.jsonl"), `${JSON.stringify(event)}\n`, "utf8");
}

function buildPiCheckPrompt(reason: string): string {
	const trimmedReason = reason.trim();
	const reasonLine = trimmedReason ? trimmedReason : "manual PI check";
	return `/skill:pi-collab-curator Run a PI collaboration check for: ${reasonLine}`;
}

export default function piCollaborationExtension(pi: ExtensionAPI) {
	let pendingWatcher: FSWatcher | undefined;
	let wakeTimer: ReturnType<typeof setTimeout> | undefined;
	let lastWakeSignature = "";
	let suppressWakeUntil = 0;

	const triggerPiCheck = (reason: string, ctx: ExtensionContext) => {
		if (ctx.isIdle()) {
			pi.sendUserMessage(buildPiCheckPrompt(reason));
		} else {
			pi.sendUserMessage(buildPiCheckPrompt(reason), { deliverAs: "followUp" });
		}
	};

	const schedulePendingWake = (ctx: ExtensionContext) => {
		if (Date.now() < suppressWakeUntil) return;
		if (wakeTimer) clearTimeout(wakeTimer);

		wakeTimer = setTimeout(() => {
			void (async () => {
				const pendingPath = join(ctx.cwd, ".agent-collab", "events", "pending.jsonl");
				const content = await readFile(pendingPath, "utf8").catch(() => "");
				const signature = content.trim();
				if (!signature || signature === lastWakeSignature) return;

				lastWakeSignature = signature;
				if (ctx.hasUI) {
					ctx.ui.notify("Pending collaboration event detected. PI check queued.", "info");
				}
				triggerPiCheck("pending collaboration events", ctx);
			})();
		}, 500);
	};

	const startPendingWatcher = async (ctx: ExtensionContext) => {
		const eventsDir = join(ctx.cwd, ".agent-collab", "events");
		const pendingPath = join(eventsDir, "pending.jsonl");
		if (!(await exists(pendingPath))) return;

		pendingWatcher?.close();
		pendingWatcher = watch(pendingPath, () => {
			schedulePendingWake(ctx);
		});
		schedulePendingWake(ctx);
	};

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.hasUI) {
			ctx.ui.setStatus("pi-collab", "Collab curator available");
		}

		await startPendingWatcher(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (wakeTimer) {
			clearTimeout(wakeTimer);
			wakeTimer = undefined;
		}
		pendingWatcher?.close();
		pendingWatcher = undefined;

		if (ctx.hasUI) {
			ctx.ui.setStatus("pi-collab", undefined);
		}
	});

	pi.on("session_before_compact", async (_event, ctx) => {
		await appendCollaborationEvent(ctx.cwd, {
			time: new Date().toISOString(),
			from: "pi-agent",
			type: "context_compaction_requested",
			summary: "Pi session compaction is about to run. Refresh collaboration state after compaction.",
			needs_pi_check: true,
			next: "Run /pi-check compaction after the compaction finishes.",
		});
	});

	pi.registerCommand("pi-collab-init", {
		description: "Initialize the PI collaboration protocol in this project",
		handler: async (_args, ctx) => {
			const created = await initializeProtocol(ctx.cwd);
			suppressWakeUntil = Date.now() + 2000;
			await appendCollaborationEvent(ctx.cwd, {
				time: new Date().toISOString(),
				from: "user",
				type: "pi_check_requested",
				task_id: "pi-collab-init",
				summary: `Initialized PI collaboration protocol. Created ${created.length} files.`,
				files: created,
				needs_pi_check: true,
				next: "Run /pi-check pi-collab-init.",
			});

			if (ctx.hasUI) {
				ctx.ui.notify(`PI collaboration protocol initialized (${created.length} new files).`, "info");
			}

			await startPendingWatcher(ctx);
			triggerPiCheck("pi-collab-init", ctx);
		},
	});

	pi.registerCommand("pi-check", {
		description: "Request a PI collaboration state check",
		handler: async (args, ctx) => {
			const reason = args.trim() || "manual PI check";
			suppressWakeUntil = Date.now() + 2000;
			await appendCollaborationEvent(ctx.cwd, {
				time: new Date().toISOString(),
				from: "user",
				type: "pi_check_requested",
				summary: reason,
				needs_pi_check: true,
			});

			if (ctx.hasUI) {
				ctx.ui.notify("PI collaboration check queued.", "info");
			}

			triggerPiCheck(reason, ctx);
		},
	});
}
