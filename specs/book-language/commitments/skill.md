# SKILL

[Commitments](_index.md) · [USE](use.md) · [SKILL MCP](skill-mcp.md) · [Agent Skills specification](https://agentskills.io/specification)

Give an agent or one task a procedure. A skill can describe when to use a tool. Access to that tool still comes from project configuration and the owner's authorization.

```book
AGENT Reviewer
SKILL {Invoice review}
SKILL ./skills/purchase-orders/SKILL.md
SKILL https://example.org/skills/tax-checks/SKILL.md
```

Use a project skill name with `@Name` or `{Multi Word Name}`. A path starts at the project root even when the declaring Book is imported or inherited. A local directory can stand for its `SKILL.md`. A URL ending in a slash has the same convention. Owner-configured local installations can use approved absolute locations on the engine host. Keep credentials in Wallet.

## Inline procedures

A short instruction can follow the keyword directly. For arbitrary Markdown, use a fenced block on the next line. The parser keeps lines such as `USE`, `TURN TO` or `FROM` inside the block literal. The outer fence is removed when reading the procedure.

````book
TASK Review incoming invoices
SKILL Compare the supplier with the purchase order.
SKILL
```markdown
1. Compare quantities, prices and tax rates.
2. Report differences with a link to the invoice.
```
GOAL Prepare the December reconciliation.
````

## Directory and URL packages

A standard skill uses UTF-8 Markdown with YAML frontmatter containing `name` and `description`. No Promptbook-specific metadata is required. The optional `agents/openai.yaml` sidecar may supply MCP identifiers via `dependencies.tools`. These are hints. No sidecar, `allowed-tools` field or script can authorize its own installation.

Read `references/`, `assets/` and `scripts/` relative to the skill root. Local packages expose files in these subdirectories. Remote packages expose paths mentioned in the Markdown, on the same origin and within the same package. A document, resource or script can contain up to 1 MiB. The reader rejects hidden entries, links and paths outside these directories. It examines up to 256 entries. Resource reads and discovery never execute scripts.

The reader returns text as UTF-8 and binary assets as base64 data URLs. Keep files small enough for a single tool response. The engine allows up to 256,000 characters for the complete encoded response, including metadata.

A script requires separate owner approval for its exact contents and argument list. The runtime starts a self-contained snapshot in a temporary working directory with a minimal environment. JavaScript runs with Node's permission checks. On Unix hosts, Python 3, sh and bash also work when installed at the standard system paths. Review native scripts as programs with the engine user's host access. The temporary directory and environment filtering alone provide no operating system isolation. A script has 30 seconds and a 128 KiB output limit per stream.
