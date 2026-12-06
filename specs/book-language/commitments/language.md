# LANGUAGE

[Commitments](_index.md) · [Syntax](../syntax.md)

**Document:** Agent.

Alias: `LANGUAGES`. Specifies the language or languages of the agent's responses. It does not change Book commitment keywords or require project content to use the language of the CLI user.

`LANGUAGE {Project language}` reads the current `language` in `ptbk.json`. The brace form uses ordinary name normalization, so `{Project-language}`, `{Project Language}` and `{Project  language}` are equivalent. It is an engine value in this commitment, not an agent or a globally reserved Book name.

Adam declares this default so its descendants, including Expert and the ordinary core roles, inherit it. A concrete `LANGUAGE` takes precedence. Without a configured project language, the reference contributes no instruction. Resolved Books and new turns use the current setting without changing stored Books. This default covers authored natural-language task and chat names, descriptions, replies and project briefs. An explicitly requested language for a particular deliverable may differ.
