# Project model: agents, tasks, chats, decisions and external activities

[Main specification](../_main.md) · [Book language](../book-language/_index.md) · [Resolution](../book-language/references.md)

## The five project Book entities

A Promptbook project is a Git-backed graph of agents, tasks, chats, decisions and external activities. Each entity has a readable `.book` whose opening `AGENT <name>`, `TASK <name>`, `CHAT <name>`, `DECISION <name>` or `EXTERNAL ACTIVITY <name>` declares its kind and normalized logical identity. They share the parser, not their execution semantics. A filename is a storage hint.

- **Agent — who:** persistent role, instructions and capabilities.
- **Task — what:** bounded or recurring executable work, with one primary responsible agent (additional collaborators may be linked).
- **Chat — conversation:** durable communications among humans and agents; independent of task existence.
- **Decision — human judgment:** a structured request for a choice, its evidence, human resolution and reusable precedent, independent of chat length.
- **External activity — what happened:** a durable Book audit entity for one logical external effect, generally under a task; project-wide history. Engine/system effects may have no ordinary task.

```mermaid
erDiagram
    AGENT o|--o{ TASK : "primary responsibility"
    AGENT }o--o{ AGENT : "team"
    AGENT }o--o{ CHAT : "participates"
    AGENT }o--o{ DECISION : "escalates or applies"
    TASK }o--o{ TASK : "depends or relates"
    TASK }o--o{ CHAT : "origin and discussion"
    TASK }o--o{ DECISION : "affected work"
    CHAT }o--o{ DECISION : "discusses"
    TASK o|--o{ EXTERNAL_ACTIVITY : "records"
    DECISION }o--o{ EXTERNAL_ACTIVITY : "informs effect"
```

| Relationship | Cardinality | Runtime meaning |
| --- | --- | --- |
| Agent–Task | one primary agent per assigned task; many tasks per agent | Agent executes the task; unassigned tasks await routing. Other agents can consult. |
| Agent–Chat | M:N | Participants; a chat can exist without any task. |
| Task–Chat | M:N | Origin, discussion, status, consultation. |
| Agent–Decision | M:N; at least one escalating agent | Escalation attribution; precedent belongs to the project, not the agent. |
| Task–Decision | M:N, optional | Explicitly affected unfinished work waits; unrelated work continues. |
| Chat–Decision | M:N, optional | Structured decision is linked from a conversation, never embedded as the sole record. |
| Task–External activity | 1:N, except system activity without an ordinary task | An actual or planned external effect and attempts have one owning task. |
| Decision–External activity | M:N, optional | An effect may depend on several decisions; one decision may inform several effects. |
| Generic Book LINK | M:N | References alone neither schedule work nor grant authority. |

The entity graph is not a hierarchy; the normalized name resolver is shared. Duplicates are maintenance issues, never merged as approvals. System tasks can exist without a Book and do not add another Book kind. See [decisions](../cli/decisions.md) for lifecycle and authority.

## Work and conversation

Agents converse without necessarily creating tasks; a later message can create several. Tasks can involve many linked chats and bounded TURN TO consultations. Human-facing chats support User and one or more agents; internal two-agent consultations retain task/conversation scope. Task agents can join an originating chat before asking questions or reporting results. Chat primarily coordinates and creates tasks for substantial execution under [chat/task relationships](../cli/chat-tasks.md).

[Chatter](../agents/core-agents/chatter.md) is the default human-facing project entry when no specialist was explicitly selected. It clarifies intent, handles basic authorized actions and uses teammates for specialist advice/work. It is an ordinary required project agent, not the scheduler or a privileged replacement for specialist tasks.

Every independently saved versioned operation follows [Git persistence](../cli/git-persistence.md). Human-facing messages save immediately and compatible changes use bounded debounced commits, preserving chronology and attribution. Agent messages inside one executing task join its result commit; conversation-scoped specialist advice without a task uses ordinary scoped authoring persistence. See [chats](../cli/chats.md).

## Engine and clients

Every active engine owns one concrete project directory, its scheduling and lifecycle state. [Exclusive locking](../cli/locking.md) prevents two engines from owning that project, even from different installations. There is no global project engine.

A dashboard is a lightweight observer/controller of that engine, not the owner of its work. There may be zero or many simultaneous terminal/browser/API clients. Opening/closing them never starts/stops the engine; their explicit commands call the same engine operations, and state changes are visible everywhere. Client presentation choices are not engine state.

The separate [global dashboard](../cli/global-dashboard.md) discovers all accessible running project engines across the local host, independently of CWD or package installation. It is a continuously refreshed table that remains open at zero entries and can attach to a selected project's view without starting it. A per-project dashboard still reports missing service actionably instead of starting one.

## Illustrative analogy (not product vocabulary)

A company follows a general framework, requires some common roles and can employ specialists. Engine system agents resemble that framework, editable core agents the required roles, and other project agents specialists. This illustrates ownership/evolution, not legal entities, permissions or employment categories; [agent definitions](../agents/_index.md) are normative.

Likewise, Expert resembles a built-in runtime function while a core Book resembles a small extensible starter program. This does not prescribe an implementation language. See [engine/project evolution](engine-and-project.md).
