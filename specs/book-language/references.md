# One resolver for agent, task, chat and decision names

[Book language](_index.md) · [Project model](../concepts/project-model.md)

## Name is identity

Agents, tasks, chats and decisions use the **same** reference forms and normalization. There are exactly two forms, and they mean the same thing:

- **`@Name`** for a one-word name without spaces: `@Adam`, `@Paul`, `@Developer`.
- **`{Name}`**, single braces, for any name and required for a multiword name: `{Adam}`, `{Paul Smith}`, `{Frontend Developer}`, `{Discuss CSV export}`.

`@Adam` and `{Adam}` are the same reference written in two syntaxes; neither carries additional meaning. Generated references use `@Name` for a one-word name and `{Name}` otherwise. Unbraced `@` stops at its token boundary, never greedily consumes following prose. These forms work in any entity kind, in dedicated reference commitments and in meaningful nonliteral Book content.

Double braces are **not** a reference form. `{{Frontend Developer}}` neither resolves nor is read as `{Frontend Developer}` wrapped in extra braces; it stays literal text (for example a template placeholder or `${{ env.NAME }}`). In a dedicated reference commitment such as FROM, LINK or CHAT MEMBER it is a malformed reference, and validation tells the writer to use `{Frontend Developer}`.

Compare normalized names by removing differences in case, diacritics and separator spelling (spaces, underscores, hyphens and equivalent word boundaries). `{Čeněk}`, `@Cenek` and `{c e n e k}` have the same logical name; likewise `{Frontend Developer}`, `{FrontendDeveloper}`, `{frontend     Developer}`, `{Frontend_Developer}`, `{-Fronténd Developer}` and `@FrontendDeveloper` all name the same agent. Normalization is **exact comparison after canonicalization**, not fuzzy or semantic name matching. Retain the declared display spelling in user interfaces and files.

There is **no separate TASK ID, CHAT ID, DECISION ID or AGENT ID**. The logical key comes from the name content of the opening AGENT, TASK, CHAT, DECISION or EXTERNAL ACTIVITY commitment, excluding that keyword, regardless of basename or extension. The kind is not added as another name namespace: an agent and task with the same normalized name still compete under the shared resolver. Changing the declared name changes reference identity and requires explicit reconciliation of affected links and historical evidence; moving the file without renaming does not. Preserve actual Git provenance, attempts and occurrences without manufacturing an opaque entity ID.

Automatically created task/chat names follow [generated-name policy](../cli/generated-names.md). Their date/time text and any discriminator are ordinary parts of the full name: normalize them with everything else, never strip them or match only the descriptive title. Reference the final persisted name rather than guessing a filename or the pre-disambiguation proposal. Existing valid names without dates remain valid and are not renamed during lookup.

## Ordered resolution

Resolve a name in the selected project directory, not another current directory, package installation or arbitrary parent. Use the same algorithm regardless of the source entity kind. No source wins by matching the reference's original case, accents, separators or filename more closely; **normalize before comparing** and use only precedence to select the winner. Ask in this order and stop at the first match:

1. **Is it a built-in reference?** `@Void`/`@Null` (also legacy `0`), `@Expert` and `@User` resolve to [system agents](../agents/system-agents.md). `@Manual` and `@Specs` resolve to engine-owned knowledge in [IMPORT](commitments/import.md) and [KNOWLEDGE](commitments/knowledge.md). The equivalent brace forms work for all built-ins. [`LANGUAGE {Project language}`](commitments/language.md) is a contextual engine value and does not reserve a name in the shared Book namespace.
2. **The `agents/` folder:** every Book in the agents directory (`paths.agents`, `agents/` by default), recursively, including hidden supporting definitions such as `agents/.core/`. Shallow before deep, then by stable lexical path.
3. **The rest of the project not ignored by Git:** `tasks/`, `chats/`, `decisions/` and every other location. Shallow before deep (depth below `tasks/`, `chats/` or `decisions/` for Books inside them, otherwise below the project root), then `tasks/`, `chats/`, `decisions/`, other locations, then stable lexical path.
4. **Git-ignored project content:** only after both nonignored tiers, search eligible ignored `.book` definitions, including generated artifacts and `node_modules`, with the same depth, folder and path order.

Never let exact surface spelling alter that rank. An agents-folder Book therefore wins over a same-named Book anywhere else, however shallow, and any nonignored Book wins over ignored content.

Every built-in name is reserved in every project loaded by the running engine, including projects created by older releases. A project Book whose normalized name collides with a built-in is diagnosed and excluded from name resolution. The engine leaves its file in place so the owner can inspect it, rename its declaration and update references that should still use the project Book.

The first definition whose **normalized declared name** matches wins. There is no merge of Books and no automatic fallback to another definition because it spells the name more precisely. Folder names determine lookup precedence, not entity kind or identity; the opening commitment supplies kind. An explicit source path can be used where an API requires unambiguous source inspection, but it is not an alternate entity ID or permission to evade the logical resolver.

Within a tier and path order, duplicates are **shadowed, not fatal by default**. Report competing paths, effective winner and potential category mismatches as diagnostics for [Fixer](../agents/core-agents/fixer.md) to inspect. A reference in an agent-only commitment such as FROM or TASK AGENT must resolve to the correct type; if the winning Book is a task/chat, report the mismatch instead of silently selecting a lower-priority agent. Missing, malformed or category-incompatible references never select a random fallback.

Excluded from discovery: Git metadata, local `.ptbk/` runtime/browser profiles, `traces/` evidence, `actions/` audit data and other explicit data-only regions; do not escape the project through symlinks or traverse nested project runtime. Include hidden supporting agents and ignored dependencies only in their stated tiers, without automatically selecting them for general work. Discovery must be read-only; expensive ignored-content scans may be deferred but their incompleteness must be disclosed. Cached matches must respect changed project files and Git ignore state.

## Typed meaning and graph edges

A reference can point from **any Book kind to any other** through LINK or appropriate domain commitments. These edges are **directed**: A referring to B does not require writing an inverse reference in B. Views can show both references made and references received. Multiple chats may refer to one task, and one chat may refer to multiple tasks; no relationship requires a task to exist. A link alone does not imply execution order, consultation, conversation participants, write authority or task assignment. [Chat-created tasks](../cli/chat-tasks.md) intentionally persist both directions and origin metadata; general LINK remains directed. CHAT TITLE is a changing label, never a name for resolution.

Specific commitments impose additional semantics: FROM requires an agent or supported system agent parent; TURN TO describes consultation; TASK AGENT assigns an agent; TASK PARENT/TASK DEPENDS ON require a task; CHAT MEMBER chooses a participant. Literal examples, Markdown code blocks, incidental email addresses and malformed text must not be treated as active relationships.

### Integration references

In [USE](commitments/use.md), [SKILL](commitments/skill.md) and their typed forms, the leading reference selects a project integration. [SKILL MCP](commitments/skill-mcp.md) takes a second reference for the remote skill. These references share the spelling and normalization of Book references. Their targets belong to the integration catalogue, so they create no edge to a same-named Book. Ordinary references in accompanying instructions retain their meaning.

## Examples

```book
AGENT Adam

FROM @Void

RULE Never claim work you did not verify, and report blockers honestly.
CLOSED
```

```book
AGENT Teacher

FROM @Expert

RULE …
CLOSED
```

```book
AGENT Developer

NOTE FROM @Adam is not needed; every agent without FROM inherits Adam.

TURN TO When you need to write `book` language consult with @Expert
RULE …
CLOSED
```

```book
AGENT Frontend Developer

FROM @Developer
KNOWLEDGE …
CLOSED
```

```book
AGENT Ux Designer

TURN TO When you need to write `book` language consult with @Expert, to do the frontend tasks consult with {Frontend Developer}
KNOWLEDGE …
CLOSED
```

`AGENT Ux Designer` is written with a mixed-case first word because `AGENT UX` would be a longer [commitment keyword](syntax.md#commitment-boundaries-and-content); `{UX Designer}` still names it. `@Expert` resolves at step 1 without any file. `@Developer` and `{Frontend Developer}` resolve at step 2 in `agents/`, even when a `docs/` or `node_modules/` copy uses the same normalized name.

## Acceptance outcomes

Create `AGENT Čeněk` at a higher-precedence project path and `AGENT Cenek` in `node_modules`: both `@Cenek` and `{Čeněk}` select the first, with a discoverable collision diagnostic. Create two Book files with the same normalized name in a common folder: stable lookup picks one and does not merge them; Fixer can propose a correction. Resolve every combination of agent/task/chat links, including a task↔chat M:N graph. Test source renames, case/diacritics, duplicate titles, hidden cores, excluded traces, nested projects, tie-breaking paths and wrong-kind targets without creating runtime IDs or rewriting sources during read-only lookup. `@Name` and `{Name}` references agree; `{{Name}}` resolves to nothing and is diagnosed in reference commitments. A Book in `agents/sub/` wins over a same-named Book directly in `tasks/`. Complete generated names resolve without date-aware parsing or title-only fallback.

## Active chat invitation is an action prefix

The two reference forms remain equivalent/passive. In newly accepted chat content, **`+@Adam`** or **`+{Adam}`** adds an explicit invite/address action around the same reference; **`+{Frontend Developer}`** handles a multiword name. **`+@User` / `+{User}`** uses the same operation to invite/ping the human, including a new ping when User is already a member; `@User`/`{User}` alone is passive. Plus is neither part of the name nor a third reference syntax or standalone commitment. Outside chat-message interpretation it grants no invitation/write authority. The target must resolve to a valid speaking agent or the special human User target; User is not a model speaker or a selectable agent-to-chat-with, and Void/Null remain excluded.

Use [chat rules](../cli/chats.md#references-versus-invitation) for token boundaries, literal/quoted/example exclusions, repeat invitations, multiple targets and history deduplication. Plain `@Adam`/`{Adam}` never by themselves add a member or switch the responder. Natural-language invitation uses the same operation. CHAT MEMBER records an actual accepted join; merely loading a stored reference cannot recreate an invitation.

Verify passive/active User forms, joining an absent human once, repeated explicit pings without duplicate membership, one occurrence per accepted message and no re-ping on history/recovery. [Attention and seen state](../cli/notifications.md) are separate from the underlying question/resolution and from reference lookup.
