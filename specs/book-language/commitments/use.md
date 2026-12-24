# USE

[Commitments](_index.md) · [Project tools](../../cli/tools.md) · [Wallet](../../cli/wallet.md) · [SKILL](skill.md)

An agent or task can state which service to prefer. The project owns the connection, configuration and access. An agent can still choose other enabled integrations when appropriate. Adding a preference never grants permission to use an account or perform a particular action.

```book
AGENT Accounts assistant
USE @Fakturoid for client invoices
USE Facebook for public announcements
```

The first line after the declaration selects a named project integration. The second gives natural-language guidance. Use `@Name` or `{Multi Word Name}` for an explicit lookup. Both forms use the [usual normalization](../references.md), including case, accents and separators. Thus `{Company CRM}` can select an integration named `company-crm`. Look up only project integrations in this position. An identically named agent, task or chat does not satisfy the reference. Resolve ambiguity in the project settings.

A direct HTTP(S) URL requests a streamable HTTP MCP service. Prefer a named entry for portability across installations or accounts. Keep credentials, query strings and fragments out of addresses. Use the project Wallet for authentication. Use [USE MCP](use-mcp.md) for a named local server.

## Sharing preferences

```book
AGENT Invoice procedures
USE {Fakturoid}
SKILL {Invoice review}
```

An agent can [import](import.md) the two instructions from this Book.

```book
AGENT Bookkeeper
IMPORT {Invoice procedures}
```

To use the procedure for one task, put its import in the task's own Book.

```book
TASK Check December invoices
TASK AGENT @Auditor
IMPORT {Invoice procedures}
GOAL Report missing purchase orders.
```

The task example assumes an existing Auditor agent. Its next unrelated task keeps its own preferences. [FROM](from.md) follows the ordinary parent chain. IMPORT expands the target's local instructions and nested imports without following that target's FROM. Both preserve the declaring source. Neither transfers an authenticated session or adds a tool to the project.

An agent can withdraw an inherited preference with `DELETE USE @Fakturoid`. This changes the effective instructions only. Project management controls whether the connection is enabled. Repeating USE adds guidance in source order. There is no `tools=` or `required=` option. Direct USE and SKILL commitments have no effect in a chat Book.
