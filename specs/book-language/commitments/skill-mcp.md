# SKILL MCP

[Commitments](_index.md) · [SKILL](skill.md) · [USE MCP](use-mcp.md)

Agents and tasks can request a specific skill from a project server that advertises the MCP Skills extension.

```book
AGENT Reviewer
SKILL MCP {Company Resources} {Invoice review}
```

The first reference identifies the MCP connection in this project. The second identifies a skill advertised by that server. Both accept the ordinary single-brace or `@Name` forms. A server with a tool catalogue alone cannot supply this commitment. The client verifies listed files against the server's skill manifest and marks dynamic content as unverified. Reading a skill never runs a script.
