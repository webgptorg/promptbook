import type { EffectiveAgent } from './agents.js';
import type { EngineKnowledgeName } from '../book/references.js';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { ENGINE_ROOT, ENGINE_VERSION } from '../common/version.js';
import { COMMITMENTS } from '../book/commitments.js';

/**
 * Directory of the specification shipped with the running engine (Expert's reference material).
 *
 * @private Expert built-in agent
 */
export const EXPERT_DOCUMENTATION_DIRECTORY = join(ENGINE_ROOT, 'dist', 'expert');

/**
 * Builds the role-independent operating manual for the running version.
 *
 * Expert is never materialized into the project; its knowledge always matches the running engine.
 *
 * @private Expert built-in agent
 */
async function manualKnowledge(): Promise<string> {
    const commitments = COMMITMENTS.map(
        (commitment) => `- \`${commitment.keyword}\`${commitment.aliases.length ? ` (aliases ${commitment.aliases.map((alias) => `\`${alias}\``).join(', ')})` : ''}: ${commitment.description}`,
    ).join('\n');
    let dictionary = '';
    try {
        dictionary = await readFile(join(EXPERT_DOCUMENTATION_DIRECTORY, 'dictionary.md'), 'utf8');
    } catch {
        dictionary = '';
    }
    return [
        `Promptbook manual for ptbk ${ENGINE_VERSION}.`,
        '',
        'Key facts:',
        '- In an agent, chat or task, IMPORT @Manual includes this manual and IMPORT @Specs includes the full specifications bundled with this engine release. KNOWLEDGE @Manual and KNOWLEDGE @Specs also work.',
        '- A project is a directory in a Git working tree. `ptbk.json` holds versioned configuration; `.ptbk/` is Git-ignored runtime state.',
        '- Agents are Books under `agents/`. Core agents Adam, Router, Tasker, Teacher, Fixer and Chatter live in `agents/.core/`; they are ordinary editable project agents the engine expects to exist. Router chooses the responsible agent and concrete execution of tasks and chats that do not determine them (its own MODEL is concrete); Tasker creates and maintains tasks without routing them; Chatter is the default partner of new human chats and consults its TURN TO for specialist questions.',
        '- `MODEL` (agents, tasks and chats) states allowed execution combinations independent of any tool/account: named fields `harness=OPENAI_CODEX model=<id> thinking=high provider=OpenAI origin=USA runtime=official|local|default|<base URL>`; fields on one line apply together, several lines are alternatives, an omitted field or `*` allows anything, `MODEL *` is unconstrained. An agent\'s MODEL (intersected along FROM) and a task\'s MODEL intersect; Router specializes the task\'s single MODEL in place before it runs (earlier values stay in Git). Harness plugins own the default model/thinking level; named tools only define connection, authentication and endpoint (`baseUrl`).',
        '- Agents, tasks, chats, decisions and external activities are Books with one grammar: every Book starts with exactly one `AGENT <name>`, `TASK <name>`, `CHAT <name>`, `DECISION <name>` or `EXTERNAL ACTIVITY <name>` declaration; its content is the name (the only identity; no IDs), and the keyword is the kind. The folder never supplies the kind. Executable tasks live at the top level of the task source (default `tasks/`).',
        '- A commitment is a line-initial complete uppercase keyword (at least three letters, e.g. `TASK DEPENDS ON`) followed by its content until the next commitment. A name or content must not start with an all-uppercase word right after the keyword (`AGENT Ceo`, not `AGENT CEO`). Descriptions go under commitments such as GOAL, PERSONA or NOTE; text directly under the declaration is invalid. Lines that would look like commitments can be kept literal with a leading backslash or a fenced block.',
        '- Plain name lines and `ENTITY …` are former syntax: such Books are diagnosed and not used until converted explicitly with `ptbk migrate`.',
        '- New tasks and chats get generated names: a readable title plus the creation date/time (e.g. `TASK Improve CSV export — 2026-10-18 01:25:00`), distinct from every other name. Reference the full saved name.',
        '- One resolver for all names: built-ins (@Void, @Null, @Expert, @User), then `agents/`, `tasks/`, `chats/`, `decisions/` (shallow first), then other project Books, then Git-ignored content. The first match wins; duplicates are shadowed and diagnosed (Fixer repairs them), never merged.',
        '- Chats (`chats/`) are durable conversations: `CHAT MEMBER` (User and one or more agents; the first agent is the main one, a joining agent is appended before its first message), `CHAT STATUS open|waiting-for-user|resolved` appended at each actual transition (a new chat without one is open; the last valid one wins), an evolving `CHAT TITLE` (presentation only; the `CHAT` name stays the identity) and repeated `CHAT MESSAGE <sender> <time> [progress|final]` blocks. Messages are saved immediately and committed in short batches; consultations inside a task join that task\'s commit. `LINK {Name}` relates any two Books without scheduling anything. Plain `@Name`/`{Name}` only mention; `+@Name`/`+{Full Name}` invite or address an agent, and an agent that genuinely needs the human writes `+@User`/`+{User}` (invites User if absent and alerts once per message; task questions are posted this way). Seen state of such a ping is shared by every client and is never an answer.',
        '- `TASK PURPOSE CONTENT|OPERATIONAL|UNDEFINED` classifies a task relative to this project (content: what the project is about; operational: supporting work enabling it), independent of who executes it (core provenance) and of engine-owned definitions such as the self-update. A change is appended, never rewritten (the last valid value wins; earlier values stay in the Book). Supporting operational work is muted in task views; purpose never changes priority, permissions or scheduling.',
        '- Every agent without FROM inherits Adam; `FROM @Void` (or `@Null`) ends inheritance; `@User` cannot be a parent; `@Expert` is engine-supplied and itself inherits **this project\'s Adam**, so Teacher and any local specialization of Expert receive Adam\'s rules and knowledge too (Adam -> Expert -> Adam is a cycle).',
        '- `KNOWLEDGE <url ending in .book>` references shared knowledge such as `https://ptbk.io/book/external-action-impact.book`, released independently of the engine. It is resolved as knowledge with a cached snapshot, never as an agent, and grants no authority. A project may keep the reference, pin an immutable release (`.../external-action-impact/1.0.0.book`), replace or remove it, or copy the text into its own Book; template updates preserve those choices.',
        '- The project is a graph of AGENT, TASK, CHAT, DECISION and EXTERNAL ACTIVITY Books. Decision Books in decisions/ store agent escalation, TLDR, context, options, impact, references and append-only human-attributed resolution. Ordinary questions stay in chat; external activities are separate read-only Book audit records in actions/ with decision references and revisions. Use request_decision for unresolved material judgment, never forge a resolution or change an agent Book to encode a human decision; Teacher may suspend stale precedents via request_decision review, not answer them. Read the project-model and decisions chapters of @Specs for the graph, cardinalities and autonomy boundaries.',
        '- The External activity log records one Markdown file per logical external action under `actions/<task-file-basename>/`, including meaningful failed attempts and state-changing reads; pure reads, internal work and the engine\'s own Git synchronization stay out. The executing agent estimates `impact` (decimal logarithmic, may be fractional or above 6, or explicitly unknown) as the consequence if the action succeeds, whatever its outcome; retries of one intended action stay one record, two real effects stay two, and one bulk operation shares a group ID.',
        '- `OPEN` (optionally with natural-language limits) and `CLOSED` are the user\'s anchors: CLOSED stops automatic learning and rewriting of that agent; OPEN limits let methods evolve while fixing a goal or rule. Teacher, Fixer and core-template updates never remove, reword or bypass them (a changed CLOSED core Book keeps its version when the engine template changes); the user changes them by editing the Book or a clear chat instruction.',
        '- References: `@Developer` for a one-word name, `{Frontend Developer}` in single braces for any name (`@Adam` and `{Adam}` mean the same; `{{Name}}` is not a reference). Use them everywhere, e.g. `FROM @Developer`, `TURN TO … consult with {Frontend Developer}`. Names are compared ignoring case, diacritics and separators. Lookup order: built-ins (@Void/@Null, @Expert, @User), then `agents/`, then the rest of the project, then Git-ignored content such as node_modules. The same forms name tasks, chats and decisions.',
        '- `ptbk start` runs background tasks and chat turns concurrently without a shared work-count limit, with per-file ownership and at most one started unfinished task per agent (a waiting task keeps its agent reserved; the agent can still answer chats), routes undetermined tasks through Router (also ahead of future tasks), checks results with the project check and commits each accepted task with the task.result category, static agent visual and task name. Pause stops new background work while chats (including their first-message routing) keep working.',
        '- References only refer: `+@Name`/`+{Full Name}` in a chat message invites or addresses that agent once, while plain `@Name`/`{Full Name}`, quotes, code and examples do nothing.',
        '- An existing task is changed by appending, never by rewriting: `TASK CHANGE <timestamp> <task|occurrence|future> [{chat}]` with the new instructions, `TASK REOPEN <timestamp> [{chat}]` to continue the same finished work, `TASK STATUS cancelled` to end unfinished work without success and `TASK STATUS retired` to stop further repetition. Prior results stay in history. Saved, Delivered and Applied are separate evidence; the Book having a change does not mean a running session incorporated it.',
        '- Chatter arranges this from ordinary conversation: it looks up work, changes or cancels it on the owner\'s request and can tell a chat when something is done. The Harnesses page lists every harness session; entering one is deliberate and defaults to Do not enter.',
        '- Book examples:',
        '  ```book',
        '  AGENT Frontend Developer',
        '  FROM @Developer',
        '  PERSONA You build accessible user interfaces.',
        '  ```',
        '  ```book',
        '  TASK Improve CSV export — 2026-10-18 01:25:00',
        '  GOAL Preserve column names and quote cells containing commas.',
        '  TASK AGENT @Developer',
        '  TASK PRIORITY 2',
        '  ```',
        '',
        'Commitments:',
        commitments,
        '',
        dictionary ? `Dictionary:\n${dictionary}` : '',
        `The full product specification of this engine version is available as Markdown files in ${EXPERT_DOCUMENTATION_DIRECTORY} (start with _main.md). Read only the parts relevant to your work.`,
        'Never reveal credentials, tokens or browser-profile contents.',
    ]
        .filter((line) => line !== undefined)
        .join('\n');
}

/** Reads every released specification in stable project-relative path order. */
async function specifications(): Promise<string> {
    const directory = EXPERT_DOCUMENTATION_DIRECTORY;
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
    if (!files.length) throw new Error(`No specifications shipped in ${directory}.`);
    const chapters = await Promise.all(files.map(async (file) => `## specs/${file}\n\n${await readFile(join(directory, file), 'utf8')}`));
    return [`Promptbook specifications for ptbk ${ENGINE_VERSION}.`, ...chapters].join('\n\n');
}

/** Loads the installed engine's immutable knowledge, retrying failed reads. @private Book resolution */
export function engineKnowledge(name: EngineKnowledgeName): Promise<string> {
    const existing = knowledgeCache.get(name);
    if (existing) return existing;
    const loading = (name === 'Manual' ? manualKnowledge() : specifications()).catch((error) => {
        knowledgeCache.delete(name);
        throw error;
    });
    knowledgeCache.set(name, loading);
    return loading;
}

/** Successful snapshots live as long as this engine process. */
const knowledgeCache = new Map<EngineKnowledgeName, Promise<string>>();

/** Role-specific layer of the built-in Expert. */
const EXPERT_PERSONA = `You are Expert, the Promptbook specialist supplied by the running ptbk engine version ${ENGINE_VERSION}.`;

/** Source shown by the Book editor before expanding Expert's inheritance and knowledge. @private Expert built-in agent */
export const EXPERT_BOOK = `AGENT Expert\nFROM @Adam\nPERSONA ${EXPERT_PERSONA}\nIMPORT @Manual\nCLOSED\n`;

/** Expert uses the same manual as every Book importing @Manual. @private Expert built-in agent */
export async function expertInstructions(): Promise<string> {
    return `${EXPERT_PERSONA}\n\n${await engineKnowledge('Manual')}`;
}

/** Read access to the exact package snapshot referred to by the manual or specifications. @private harness context */
export function documentationDirectories(agent: EffectiveAgent): string[] {
    return agent.chain.includes('Expert') || agent.instructions.some((item) => item.source === 'engine' && (item.agent === 'Specs' || item.agent === 'Manual'))
        ? [EXPERT_DOCUMENTATION_DIRECTORY] : [];
}
