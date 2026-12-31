# Commitments

[Book language](../_index.md)

Each canonical commitment has one specification file. Listed aliases share its semantics and file; keywords containing spaces remain a single commitment. All kinds use the same [uppercase boundary and content rules](../syntax.md); semantic validation does not introduce another grammar.

## Foundational type-and-name commitments

Exactly one of these starts a Book. Its content is the entity's name; subsequent commitments develop that same entity.

- [AGENT](agent.md)
- [TASK](task.md)
- [CHAT](chat.md)

## Shared links

- [LINK](link.md)
- [MODEL](model.md): Shared execution constraints and resolved choice for agents, tasks and chats.

## Chat commitments

- [CHAT MEMBER](chat-member.md)
- [CHAT TITLE](chat-title.md)
- [CHAT MESSAGE](chat-message.md)
- [CHAT MESSAGE STEPS](chat-message-steps.md): Structured, bounded reply activity accompanying progress.
- [CHAT MESSAGE AUDIO](chat-message-audio.md): Recorded speech equivalent to one message, with project assets and optional call timing.
- [CHAT STATUS](chat-status.md)

## Agent and shared instructions

- [PERSONA](persona.md)
- [GOAL](goal.md)
- [RULE](rule.md)
- [KNOWLEDGE](knowledge.md)
- [STYLE](style.md)
- [LANGUAGE](language.md)
- [WRITING SAMPLE](writing-sample.md)
- [WRITING RULES](writing-rules.md)
- [SAMPLE](sample.md)
- [FORMAT](format.md)
- [TEMPLATE](template.md)
- [FROM](from.md)
- [IMPORT](import.md)
- [ACTION](action.md)
- [USE](use.md)
- [USE MCP](use-mcp.md)
- [USE REST](use-rest.md) (reserved)
- [SKILL](skill.md)
- [SKILL MCP](skill-mcp.md)
- [TURN TO](team.md)
- [OPEN](open.md)
- [CLOSED](closed.md)
- [NOTE](note.md)
- [DELETE](delete.md)
- [DICTIONARY](dictionary.md)

## Task commitments

- [TASK PURPOSE](task-purpose.md): Project-relative content/system work with source-preserved transitions.
- [TASK AGENT](task-agent.md)
- [TASK PRIORITY](task-priority.md)
- [TASK AFTER](task-after.md)
- [TASK DUE DATE](task-due-date.md)
- [TASK DONE](task-done.md)
- [TASK STATUS](task-status.md)
- [TASK REPEAT](task-repeat.md)
- [TASK DEPENDS ON](task-depends-on.md)
- [TASK PARENT](task-parent.md)
- [TASK RUNNER](task-runner.md)
- [TASK NOTE](task-note.md)
- [TASK ORIGIN](task-origin.md)

## Historical syntax

[Former ENTITY declaration](entity.md) documents conversion of existing sources only. It is not a canonical commitment or an alternative to the opening AGENT, TASK, CHAT, DECISION or EXTERNAL ACTIVITY.

## Task amendments and reopening

- [TASK CHANGE](task-change.md): Chronological amendment, scope and optional source chat.
- [TASK REOPEN](task-reopen.md): Continue the same work while retaining earlier completion.

- [DECISION and DECISION commitments](../../cli/decisions.md): structured human choice, precedent and resolution history.
