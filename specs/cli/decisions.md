# Decisions
The decision inbox is the management meeting with the project's agents. Agents escalate truly unresolved human judgment, not routine technical work or ordinary questions. Human users initiate ordinary work via Chatter; no creation button is needed. The durable decision data lives in `decisions/*.book`, not in agent source, chat text or activity log. See the [entity graph](../concepts/project-model.md).

| Data | Commitment | Meaning |
| --- | --- | --- |
| Identity | DECISION | Shared normalized Book name |
| Responsible agents | DECISION AGENT | One or more references |
| Affected tasks/chats/activities | DECISION TASK / CHAT / ACTIVITY | Optional repeated references; activity uses its audit ID |
| Creation | DECISION CREATED | ISO timestamp |
| TLDR and evidence | DECISION SUMMARY / CONTEXT | Concise question and expandable full context |
| Impact | DECISION IMPACT | JSON score (number or null), reason, effective methodology |
| Alternatives | DECISION OPTION / MODE | JSON key, label, detail; single or multiple |
| Comparable topic | DECISION TOPIC | Explicit narrow comparison key, never blanket authorization |
| Recommendation | DECISION RECOMMENDATION | Optional agent advice |
| Human event | DECISION RESOLUTION | JSON event, timestamp, actor identity and channel, choices or custom answer, comment, future applicability, optional rule |

Pending decisions are ordered unknown impact first (cannot assume low), then highest impact and longest waiting. Application and Console clients display the unresolved count and a distinct history view. Owners and members allowed to write chat may answer; read-only members may inspect. CLI records the OS user. A decision answer has the same revision check in all clients. Revision, withdrawal, archive and reopen append history, never delete prior authorship; a revoked or archived decision is not approval. Comments and deferral are not answers. Applying to future is checked by default. No credentials; Wallet owns protected inputs.

## Autonomy

Use the same [external-action impact scale](../concepts/external-action-impact.md). Initial defaults: below 2 can reuse a narrow precedent after three matching consistent human answers; 2–below 3 requires human resolution unless already covered by clear authorization; 3 or higher and unknown impact require escalation for novel choices. Future project-defined settings and richer revision/expiry semantics are separate follow-ups. An explicit future rule guides the applicable agent, not a bypass of authorization or high-impact controls. Only actual human decisions are durable; autonomous use of precedent creates no fake human record.

## Runtime

The task agent calls `request_decision` with title, summary, full context, options, impact and reason, optional topic and links. Pending result checkpoints the dependent task; independent agents and supervision still run. With a matching explicit future precedent the agent may continue inside existing authority. Checkpoints survive restart, and human updates wake the scheduler. A named missing or invalid decision never means approval. The engine's `begin_external_action` validates known decision blockers; this is not a universal sandbox for arbitrary native harness tools. A rejected/withdrawn decision supplies negative feedback instead of authorization. Never repeat an already executed effect just because a decision changed.

CLI: `ptbk decisions` reviews the inbox; `ptbk decisions --history` reviews earlier choices; pass the exact decision name and option key(s) or custom answer. `--operation` selects answer/comment/defer/revoke/archive/reopen, `--once` limits the answer to this occurrence, and `--comment`/ `--rule` give complementary context. In a linked chat, an authenticated human can explicitly type `/decision {Decision name} option-key` or custom answer. Ordinary conversational prose never silently approves a decision.
