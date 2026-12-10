# IMPORT

[Commitments](_index.md) · [Syntax](../syntax.md)

**Documents:** Agent, task and chat.

Alias: `IMPORTS`. Includes instructions from another project agent at the declaration's position rather than selecting another parent. Multiple imports may be used. Resolve the declaring source correctly, preserve provenance and reject inclusion cycles or unresolved required sources. It does not install an external agent service.

An agent, task or chat can import engine-owned knowledge using `IMPORT @Manual` or `IMPORT @Specs`. The equivalent `KNOWLEDGE @Manual` and `KNOWLEDGE @Specs` forms also work. Manual contains the operating knowledge used by Expert, without assuming its role. Specs contains every Markdown chapter under the running release’s packaged specification directory, in path order. Project Books cannot shadow either name. Importing a project agent recursively expands its local imports in order. Mentions inside examples, rules and messages remain literal. Dependencies and chat participation keep their existing semantics.

The CLI Console’s Agents page lists both sources. Press **M** for Manual or **P** for Specs. In an agent’s Book editor, **Ctrl+R** opens its resolved Book, including the current draft, inherited and imported instructions, the effective model and learning policy. **Esc** returns to the original cursor and draft. The preview cannot save. Cycles and missing imports appear as diagnostics.
