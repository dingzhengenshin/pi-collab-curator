# PI Collaboration Curator

A Pi package that turns PI agent into a collaboration curator for human-led work with
Codex and Claude Code.

PI agent owns context curation and completion checks. Codex and Claude Code do
implementation and review through a shared file protocol.

## Install

From a local checkout:

```bash
pi install /absolute/path/to/pi-collab-curator
```

From GitHub after publishing:

```bash
pi install git:github.com/<user>/pi-collab-curator@v0.1.0
```

For a project-local install that teammates and other machines can reuse:

```bash
pi install -l git:github.com/<user>/pi-collab-curator@v0.1.0
```

## Use In A Project

Start Pi in the target project and run:

```text
/pi-collab-init
```

Then run a check:

```text
/pi-check initial-protocol
```

The package creates and manages:

```text
.agent-collab/
  README.md
  mission.md
  current-state.md
  assignments.md
  claims.md
  decisions.md
  checklist.md
  handoff.md
  events/
    pending.jsonl
    archive.jsonl
  logs/
```

## Commands

- `/pi-collab-init`: initialize `.agent-collab/` in the current project.
- `/pi-check [reason]`: append a PI check event and ask PI agent to curate state.

## Auto Wake

PI can wake automatically only while a Pi process is already running in the project.
The extension watches `.agent-collab/events/pending.jsonl`. When Codex, Claude Code, or
another process appends a pending event, the extension queues a PI check message.

This does not start Pi from a closed terminal. It turns a running Pi session into a
project steward that reacts to collaboration events.

## Protocol

Execution agents read the short state files, not full history:

- `.agent-collab/mission.md`
- `.agent-collab/current-state.md`
- `.agent-collab/assignments.md`
- `.agent-collab/claims.md`
- `.agent-collab/decisions.md`
- `.agent-collab/handoff.md`

PI agent processes `.agent-collab/events/pending.jsonl`, updates state, and archives
processed events.
