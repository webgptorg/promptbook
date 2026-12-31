# Decisions
The decision inbox is the management meeting with the project's agents. Agents escalate truly unresolved human judgment, not routine technical work or ordinary questions. Human users initiate ordinary work via Chatter; no creation button is needed. The durable decision data lives in `decisions/*.book`, not in agent source, chat text or activity log. See the [entity graph](../concepts/project-model.md).

| Data | Commitment | Meaning |
| --- | --- | --- |
| Identity | DECISION | Shared normalized Book name |
| Responsible agents | DECISION AGENT | One or more references |
| Affected tasks/chats/activities | DECISION TASK / CHAT / ACTIVITY | Optional repeated references; activity uses a Book reference to Activity + its stable logical effect ID |
| Creation | DECISION CREATED | ISO timestamp |
| TLDR and evidence | DECISION SUMMARY / CONTEXT | Concise question and expandable full context |
| Impact | DECISION IMPACT | JSON score (number or null), reason, effective methodology |
| Alternatives | DECISION OPTION / MODE | JSON key, label, detail; single or multiple |
| Comparable topic | DECISION TOPIC | Explicit narrow comparison key, never blanket authorization |
| Recommendation | DECISION RECOMMENDATION | Optional agent advice |
| Human event | DECISION RESOLUTION | JSON event, timestamp, actor identity and channel, choices or custom answer, comment, future applicability, optional rule |

Pending decisions are ordered unknown impact first (cannot assume low), then highest impact and longest waiting. Application and Console clients display the unresolved count and a distinct history view. Owners and members allowed to write chat may answer; read-only members may inspect. CLI records the OS user. A decision answer has the same revision check in all clients. Revision, withdrawal, archive and reopen append history, never delete prior authorship; a revoked or archived decision is not approval. Comments and deferral are not answers. Applying to future is checked by default. No credentials; Wallet owns protected inputs.

## Autonomy

Use the same [external-action impact scale](../concepts/external-action-impact.md). The project-wide `ptbk.json` setting `decisionAutonomy` has the following presets, with optional scalar overrides:

| Mode | Learned below | Mandatory human review at/above | Consistent human precedents |
| --- | ---: | ---: | ---: |
| CAUTIOUS | 1 | 2 | 5 |
| BALANCED (default) | 2 | 3 | 3 |
| AUTONOMOUS | 3 | 4 | 2 |

Thresholds must satisfy 0 ≤ low ≤ high and at least two precedents. Unknown impact always escalates. Use `ptbk decisions --policy`, `ptbk decisions --autonomy balanced`, optionally `--low-impact`, `--high-impact`, `--precedents`; App Settings uses the same engine service. Both setup flows offer the preset. An explicit human future rule may be reused below the mandatory-review threshold when narrowly comparable; repeated human choices are needed for learned autonomy. Match the intended effect, not the execution tool or agent; agents supply canonical effect topics, option keys and semantic alternatives. Ambiguous or conflicting precedents require another human decision. An explicit human supersession (CLI --supersedes, same scoped topic) records a DECISION SUPERSEDES Book reference and excludes the named old rule from future reuse; expiry or revocation of the successor does not silently resurrect it. No latest-wins heuristic. Linked planned activities (including inherent batches) aggregate on the logarithmic impact scale; unknown membership/impact fails closed. Never count retries twice. Only human answers contribute; automatic reuse never creates a human decision event.

Teacher can suspend stale answered precedents and propose a new decision. An originating agent can withdraw a stale pending request with a reason; these are separate append-only DECISION REVIEW events, not human answers. Human revisions and explicit revocations retain history. Technical expiry via `--expires-at` excludes expired rules from future reuse but preserves attribution; no extra UI controls.

## Runtime

The task agent calls `request_decision` with title, summary, full context, options, impact and reason, optional topic and links. Pending result checkpoints the dependent task; independent agents and supervision still run. With a matching explicit future precedent the agent may continue inside existing authority. Checkpoints survive restart, and human updates wake the scheduler. A named missing or invalid decision never means approval. The engine's `begin_external_action` validates known decision blockers; this is not a universal sandbox for arbitrary native harness tools. A rejected/withdrawn decision supplies negative feedback instead of authorization. Never repeat an already executed effect just because a decision changed.

CLI: `ptbk decisions` reviews the inbox; `ptbk decisions --history` reviews earlier choices; pass the exact decision name and option key(s) or custom answer. `--operation` selects answer/comment/defer/revoke/archive/reopen, `--once` limits the answer to this occurrence, and `--comment`/ `--rule` give complementary context. In a linked chat, an authenticated human can explicitly type `/decision {Decision name} option-key` or custom answer. A clear exact option response to a uniquely linked pending decision is also accepted; ambiguous prose stays in chat. The resolution carries the chat reference and original human identity.
