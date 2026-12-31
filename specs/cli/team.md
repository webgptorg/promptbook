# Scoped TURN TO consultations

[Main specification](../_main.md) · [TURN TO commitment](../book-language/commitments/team.md) · [Chats](chats.md)

TURN TO describes in ordinary language whom an agent may consult and when. It is neither inheritance nor a reporting hierarchy. A may consult B and vice versa. An advisor uses its own instructions without creating an independent executing task or gaining authority beyond the originating work/conversation.

## Task-scoped consultation

Record an agent↔agent consultation as a two-participant Chat Book linked to its originating task, including consultations with Expert. Preserve actual messages/authors. Internal messages are batched into that task's single result commit, not separate Git commits. Retain evidence while the task is incomplete. All-chats and related-task views can inspect these histories without confusing them with human-waiting requests. Several separate consultations can belong to one task.

## Conversation-scoped consultation

[Chatter](../agents/core-agents/chatter.md), or another selected conversational agent, may consult a teammate to answer the user without inventing a queued task. Record a two-agent internal exchange linked to the originating human-facing chat. The main agent can relay bounded advice. A specialist contributing to the human thread joins explicitly with CHAT MEMBER and speaks under its own name under [chat/task rules](chat-tasks.md); do not impersonate it or claim advice as executed work.

When no executing task owns this consultation, persist the bounded exchange as an ordinary scoped authoring operation under [Git persistence](git-persistence.md), never attach it to an unrelated task's result. Human-facing messages save immediately with bounded debounced commits. Pending/failed Git persistence stays recoverable and distinct from the saved Book. A request to perform actual specialist work creates ordinary authorized tasks instead of bypassing the queue, checks, pause or task ownership.

## Shared authority and limits

TURN TO User initiates/continues an attributed agent↔User chat with immediate saved messages and bounded debounced commits. A genuinely needed human reply uses the same `+@User`/`+{User}` ping operation as ordinary chat/task questions; a structured consultation helper normalizes its saved question rather than creating a separate alert. Existing membership and recovery do not duplicate pings. A truly blocking question checkpoints its owning task under [human interactions](user-interactions.md); shared seen state clears only the alert, not the wait. TURN TO Expert uses current engine expertise; Void/Null is a no-op. Resolve every participant through the common resolver; wrong-kind/unresolved names produce diagnostics.

Consultations remain bounded: initial defaults are five minutes, depth four, 24 calls and 128,000 response characters per task or originating bounded chat turn. Reaching limits is a visible outcome, not recursive hidden work. A reciprocal TURN TO graph never means unbounded automatic consultation. Human waiting does not hold an MCP call open through think time. Advisors cannot exceed the originator's authority or mutate unrelated task-owned content.

Each advisor uses its own effective MODEL and valid connection, not an implicit copy of the parent's harness or local-only setting. Verify content-sharing authority before forwarding the consultation. A local-only inference restriction alone is not a transitive privacy guarantee; an explicitly all-local/sensitive workflow also needs compatible routing/advisors/helpers and must wait rather than send protected context to a hosted model. Under [shared local capacity](inference-runtimes.md#shared-capacity-and-lifecycle), yield safe inference admission while awaiting advice so parent and child do not deadlock on the sole slot. Read-only consultation restrictions remain enforceable for the actual harness/runtime/model combination.

See [channels](channels.md), [system agents](../agents/system-agents.md), [traces](traces.md) and [Git persistence](git-persistence.md).

## Delegated user direction

Chatter may locate/invite the responsible specialist and coordinate further agent hierarchy under [task control](task-control.md). A trusted forwarded user instruction retains original message/source/authority and interpreted scope; ordinary agent advice does not acquire that authority by saying “the user asked.” Preserve actual agent authorship. Bounded consultation is still advice/coordination, while substantial independent new execution gets a task. Changing an existing owned task is reconciled with its actual live sessions and receipt state, never inferred complete from a handoff alone.
