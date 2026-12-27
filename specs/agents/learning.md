# Learning from completed work

[Agents](_index.md) · [Task lifecycle](../cli/execution.md)

Learning improves a maintained agent definition; it does not require training model weights. Each agent Book is open to learning unless its own final commitment says `CLOSED`. Explicit `OPEN` may be empty or carry natural-language limits, such as learning new knowledge without changing rules.

When an open project/core agent completes a task, create a follow-up task assigned to Teacher. Save it with the original task's result and completion in that same commit. The learning task identifies the agent and completed work, and follows that work in the shared queue. It is neither an invisible background edit nor a second kind of runner.

Teacher reviews the evidence actually available: task outputs, checks, actions, mistakes, chat exchanges and human corrections linked to the agent, plus diagnostic/reasoning material exposed by the harness. When a committed human↔agent chat contains a substantive correction, explicit preference or verified project-specific guidance relevant to an **open** participating agent, schedule an ordinary Teacher learning task even when no execution task was created by that chat. Associate it with the chat and source agent, deduplicate against unresolved equivalent teaching work and respect OPEN limits; do not learn blindly from arbitrary or untrusted chat content. A chat alone is never a hidden, uncommitted mutation of the agent. Unavailable private reasoning must not be invented. Persist useful learning in the allowed parts of the agent's Book, with the teaching task's own checked completion commit.

A closed agent receives no automatic teaching changes. Recheck the current learning policy before applying an update; closing an agent also protects it from an already queued learning task. OPEN does not authorize changing its own limits, expanding tool permissions or weakening project safeguards. An inherited instruction's origin must remain distinguishable from the local definition being taught.

The same constraints preserve [anchors](../concepts/anchoring.md): automatic learning, repair and core-template reconciliation may evolve unprotected methods, but cannot change the meaning of a user-fixed goal/rule or rewrite its own restrictions. The user retains ordinary authorized editing.

System agents have no editable project source to teach. Teacher itself must be closed. Deduplicate follow-ups and preserve their relationship across retries/restart. See [consistency](consistency.md) and [traces](../cli/traces.md).

## Human decisions

Persistent human choices belong in [Decision Books](../cli/decisions.md), not copied into an agent’s source as independent learned authority. Ordinary learning (tone, technical knowledge, workflow) still operates as before. Teacher may identify stale or conflicting precedent and ask the human to revise it; it must not fabricate or attribute a new human answer to itself.
