# USE MCP

[Commitments](_index.md) · [USE](use.md) · [SKILL MCP](skill-mcp.md)

Agents and tasks can prefer one project MCP server by reference, address or description.

```book
AGENT Support
USE MCP {Internal admin} for account status
USE MCP https://example.org/mcp
```

A named MCP entry can use streamable HTTP, legacy SSE or a local executable over standard input and output. For a stdio server, configure the command, arguments and any Wallet binding once in project settings. Keep the executable out of the Book. For example, `USE MCP {Internal admin}` works even when the approved program has no URL. A local command or loopback URL runs on the engine host.

Use braces for a name beginning with all capitals. Under the [Book syntax](../syntax.md), `USE MCP CRM` forms one unknown keyword, while `USE MCP {CRM}` uses the intended reference. A typed reference to a skill installation cannot select an MCP server. Authorization and availability are checked by the engine.
