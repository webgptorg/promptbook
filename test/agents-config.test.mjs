import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentCatalog, resolveEffectiveAgent, teamReferences, validateAgents } from '../dist/project/agents.js';
import { ADAM_BOOK, TEACHER_BOOK } from '../dist/project/defaults.js';
import { loadSettings, resolveSettings, updateProjectConfig } from '../dist/project/config.js';
import { projectAt } from '../dist/project/workspace.js';
import { resolveRoute } from '../dist/engine/routing.js';
import { QueueRouting } from '../dist/engine/queue-routing.js';
import { evaluateQueue, selectCandidates } from '../dist/tasks/eligibility.js';
import { Agenda } from '../dist/engine/agenda.js';
import { readTaskBook } from '../dist/tasks/book-task.js';
import { ENGINE_VERSION } from '../dist/common/version.js';
import { git, initRepository, ptbk, temporaryDirectory } from './helpers.mjs';

/**
 * Writes files relative to a root.
 */
async function files(root, entries) {
    for (const [path, content] of Object.entries(entries)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), content);
    }
}

test('agent lookup: system agents, agents/ tier, other Books, then ignored node_modules; collisions and shadowing', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        '.gitignore': 'node_modules/\n',
        'agents/.core/adam.book': 'AGENT Adam\nFROM Void\nRULE Base rule.\n',
        'agents/front.book': 'AGENT Frontend Developer\nGOAL Pretty UI.\n',
        'docs/agents/front-copy.book': 'AGENT Frontend Developer\nRULE lower tier copy\n',
        'docs/helper.book': 'AGENT Helper\nRULE help\n',
        'node_modules/pkg/vendor.book': 'AGENT Vendor Agent\nRULE from a dependency\n',
        'agents/a/dup.book': 'AGENT Twin\n',
        'agents/b/dup.book': 'AGENT Twin\n',
        'agents/reserved.book': 'AGENT User\n',
        'agents/old.book': 'Old Style\nPERSONA Former plain name line.\n',
        'tasks/task.book': 'TASK Not an agent\n',
        'docs/misplaced.book': 'TASK Placed among docs\n',
        'tasks/reviewer.book': 'TASK Reviewer\n',
        'agents/team/reviewer.book': 'AGENT Reviewer\nRULE Review.\n',
    });
    const catalog = await AgentCatalog.load(root);
    assert.equal((await catalog.resolve('{Expert}')).kind, 'system-agent');
    const front = await catalog.resolve('@FrontendDeveloper');
    assert.equal(front.kind, 'agent');
    assert.equal(front.definition.relativePath, 'agents/front.book');
    assert.equal((await catalog.resolve('{Helper}')).definition.tier, 3);
    const vendor = await catalog.resolve('{Vendor Agent}');
    assert.equal(vendor.kind, 'agent');
    assert.equal(vendor.definition.tier, 4);
    assert.ok(!catalog.ordinary().some((definition) => definition.name === 'Vendor Agent'));
    assert.deepEqual(front.shadowed.map((entry) => entry.relativePath), ['docs/agents/front-copy.book'], 'the lower-tier copy is shadowed, not merged');
    const twin = await catalog.resolve('@Twin');
    assert.equal(twin.kind, 'agent', 'same-name Books resolve deterministically (first by depth, root order, then path)');
    assert.equal(twin.definition.relativePath, 'agents/a/dup.book');
    assert.deepEqual(twin.shadowed.map((entry) => entry.relativePath), ['agents/b/dup.book']);
    assert.ok(catalog.diagnostics.some((diagnostic) => diagnostic.severity === 'warning' && diagnostic.path === 'agents/b/dup.book' && /shadow/i.test(diagnostic.message)), 'the collision is reported for Fixer');
    const wrongKind = await catalog.resolve('{Not an agent}');
    assert.equal(wrongKind.kind, 'wrong-kind', 'a task name is never silently treated as an agent');
    assert.equal(wrongKind.entry.relativePath, 'tasks/task.book');
    assert.ok(catalog.diagnostics.some((diagnostic) => /reserved/.test(diagnostic.message)));
    assert.equal((await catalog.resolve('@User')).kind, 'system-agent');
    const old = await catalog.resolve('{Old Style}');
    assert.equal(old.kind, 'invalid', 'a plain name line in agents/ is former syntax, not an implicit agent');
    assert.ok(catalog.diagnostics.some((diagnostic) => diagnostic.path === 'agents/old.book' && /ptbk migrate/.test(diagnostic.message)));
    const misplaced = await catalog.resolve('{Placed among docs}');
    assert.equal(misplaced.kind, 'wrong-kind', 'the opening declaration supplies the kind wherever the file is stored');
    assert.equal(misplaced.entry.kind, 'task');
    const reviewer = await catalog.resolve('@Reviewer');
    assert.equal(reviewer.kind, 'agent', 'the whole agents/ folder is searched before the rest of the project, however shallow');
    assert.equal(reviewer.definition.relativePath, 'agents/team/reviewer.book');
    assert.equal(reviewer.definition.tier, 2);
    assert.deepEqual(reviewer.shadowed.map((entry) => entry.relativePath), ['tasks/reviewer.book']);
    assert.equal((await catalog.resolve('{Not an agent}')).entry.tier, 3, 'tasks/ belongs to the rest of the project');
});

test('Book listing: tracked Books deleted or moved without a commit are not unreadable; the moved copy is indexed', async (t) => {
    const directory = await temporaryDirectory(t);
    const root = join(directory, 'project');
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM Void\nRULE Base rule.\n',
        'agents/moved.book': 'AGENT Moved Agent\nRULE Keep working.\n',
        'agents/deleted.book': 'AGENT Deleted Agent\nRULE Gone soon.\n',
        'agents/locked.book': 'AGENT Locked Agent\nRULE Unreadable on purpose.\n',
    });
    await git(root, ['add', '.']);
    await git(root, ['commit', '-qm', 'Books']);
    await mkdir(join(root, 'agents', '.legacy'));
    await rename(join(root, 'agents', 'moved.book'), join(root, 'agents', '.legacy', 'moved.book'));
    await rm(join(root, 'agents', 'deleted.book'));
    // A permission failure is a real read failure of an existing Book (not reproducible on Windows or as root).
    const isLockable = process.platform !== 'win32' && process.getuid?.() !== 0;
    if (isLockable) await chmod(join(root, 'agents', 'locked.book'), 0o000);
    const catalog = await AgentCatalog.load(root);
    const moved = await catalog.resolve('@MovedAgent');
    assert.equal(moved.kind, 'agent');
    assert.equal(moved.definition.relativePath, 'agents/.legacy/moved.book');
    assert.equal((await catalog.resolve('@DeletedAgent')).kind, 'missing');
    const lint = await ptbk(['lint', '--json'], { cwd: root, env: { ...process.env, NO_COLOR: '1', PTBK_HOME: join(directory, 'ptbk home') } });
    const unreadable = JSON.parse(lint.stdout).findings.filter((finding) => /Unreadable Book/.test(finding.message));
    assert.deepEqual(
        unreadable.map((finding) => finding.location),
        isLockable ? ['agents/locked.book'] : [],
        lint.stdout,
    );
    assert.equal(lint.code, 0, lint.output);
});

test('inheritance: implicit Adam, FROM chains, Expert foundation, cycles and FROM User fail; Teacher must be CLOSED', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM Void\nRULE Be careful.\n',
        'agents/.core/teacher.book': 'AGENT Teacher\nFROM Expert\nRULE Teach.\n',
        'agents/dev.book': 'AGENT Developer\nRULE Write tests.\nTURN TO Ask @Lawyer and {Missing One}.\n',
        'agents/senior.book': 'AGENT Senior\nFROM @Developer\nRULE Review.\nDELETE RULE Write tests.\n',
        'agents/loop-a.book': 'AGENT Loop Alpha\nFROM {Loop Beta}\n',
        'agents/loop-b.book': 'AGENT Loop Beta\nFROM {Loop Alpha}\n',
        'agents/doubled.book': 'AGENT Doubled\nFROM {{Loop Beta}}\n',
        'agents/bad.book': 'AGENT Bad\nFROM User\n',
        'agents/expertish.book': 'AGENT Modified Expert\nFROM Expert\nRULE Local twist.\n',
    });
    const catalog = await AgentCatalog.load(root);
    const senior = await resolveEffectiveAgent(catalog, '@Senior');
    assert.deepEqual(senior.chain, ['Senior', 'Developer', 'Adam']);
    const texts = senior.instructions.map((instruction) => instruction.text);
    assert.ok(texts.includes('Be careful.'));
    assert.ok(!texts.includes('Write tests.'), 'DELETE withdraws the inherited rule');
    assert.ok(senior.instructions.find((instruction) => instruction.text === 'Be careful.').agent === 'Adam');
    assert.ok((await resolveEffectiveAgent(catalog, '{Loop Alpha}')).diagnostics.some((diagnostic) => /cycle/i.test(diagnostic.message)));
    const doubled = await resolveEffectiveAgent(catalog, '@Doubled');
    assert.ok(doubled.diagnostics.some((diagnostic) => /FROM "\{\{Loop Beta\}\}" is not a valid reference\. References use single braces: \{Loop Beta\}/.test(diagnostic.message)), 'FROM {{…}} is malformed and points to {…}');
    assert.ok((await resolveEffectiveAgent(catalog, '@Bad')).diagnostics.some((diagnostic) => /User cannot be an inheritance parent/.test(diagnostic.message)));
    const modified = await resolveEffectiveAgent(catalog, '{Modified Expert}');
    assert.deepEqual(modified.chain, ['Modified Expert', 'Expert', 'Adam'], 'Expert inherits this project\'s Adam');
    assert.ok(modified.instructions.some((instruction) => instruction.text === 'Be careful.' && instruction.agent === 'Adam'), 'the project rule reaches a specialization of Expert');
    const diagnostics = await validateAgents(catalog);
    assert.ok(diagnostics.some((diagnostic) => /Teacher must end with CLOSED/.test(diagnostic.message)));
    assert.equal((await resolveEffectiveAgent(catalog, '@Developer')).learning.open, true);
});

test('Expert inherits the project Adam: different Adams, the composition order, cycles, opt-out and a missing Adam', async (t) => {
    const project = async (adam, more = {}) => {
        const root = await temporaryDirectory(t);
        await initRepository(root);
        await files(root, { ...(adam === undefined ? {} : { 'agents/.core/adam.book': adam }), ...more });
        return await AgentCatalog.load(root);
    };
    const texts = (agent) => agent.instructions.map((instruction) => instruction.text);
    const first = await resolveEffectiveAgent(await project('AGENT Adam\nFROM @Void\nRULE First project rule.\nKNOWLEDGE https://ptbk.io/book/external-action-impact.book\nCLOSED\n'), '@Expert');
    const second = await resolveEffectiveAgent(await project('AGENT Adam\nFROM @Void\nRULE Second project rule.\nCLOSED\n'), '@Expert');
    assert.deepEqual(first.chain, ['Expert', 'Adam']);
    assert.ok(texts(first).includes('First project rule.') && !texts(first).includes('Second project rule.'), 'the same engine has a different effective Expert in another project');
    assert.ok(texts(second).includes('Second project rule.'));
    assert.deepEqual(first.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'), []);
    assert.deepEqual(first.instructions.map((instruction) => instruction.agent), ['Adam', 'Adam', 'Expert'], 'foundation first: referenced knowledge -> Adam -> Expert');
    assert.equal(first.instructions.at(-1).source, 'engine', 'the expertise stays attributed to the engine');
    assert.equal(first.instructions.at(-1).keyword, 'PERSONA', 'asked directly, Expert is the role');
    assert.equal(first.definition, undefined, 'no Expert file in the project is required');
    assert.equal(first.learning.open, false);

    const teacher = await resolveEffectiveAgent(await project('AGENT Adam\nFROM @Void\nKNOWLEDGE https://ptbk.io/book/external-action-impact/1.0.0.book\nCLOSED\n', { 'agents/.core/teacher.book': 'AGENT Teacher\nFROM @Expert\nRULE Teach.\nCLOSED\n', 'agents/special.book': 'AGENT Special Expert\nFROM @Expert\nRULE Twist.\n', 'agents/.core/teacher2.book': 'AGENT Local Teacher\nFROM {Special Expert}\nCLOSED\n' }), '{Local Teacher}');
    assert.deepEqual(teacher.chain, ['Local Teacher', 'Special Expert', 'Expert', 'Adam']);
    assert.ok(teacher.instructions.some((instruction) => instruction.keyword === 'KNOWLEDGE' && instruction.text.endsWith('1.0.0.book') && instruction.agent === 'Adam'), 'a pinned release reaches a local specialization through Expert');

    // Adam -> Expert -> Adam is an ordinary cycle, also through a local layer; project Adam is never bypassed to hide it.
    const cyclic = await project('AGENT Adam\nFROM @Expert\nRULE Mine.\n', { 'agents/dev.book': 'AGENT Developer\nRULE Build.\n' });
    for (const reference of ['@Expert', '@Adam', '@Developer']) assert.ok((await resolveEffectiveAgent(cyclic, reference)).diagnostics.some((diagnostic) => diagnostic.severity === 'error' && /Inheritance cycle: .*Expert.*Adam|Inheritance cycle: .*Adam.*Expert/.test(diagnostic.message)), `${reference} reports the cycle`);
    const through = await project('AGENT Adam\nFROM {Local Base}\n', { 'agents/base.book': 'AGENT Local Base\nFROM @Expert\n' });
    assert.ok((await resolveEffectiveAgent(through, '@Adam')).diagnostics.some((diagnostic) => /Inheritance cycle: Adam → Local Base → Expert → Adam/.test(diagnostic.message)));

    // An agent that opts out of the chain stays out of it.
    const optOut = await resolveEffectiveAgent(await project('AGENT Adam\nFROM @Void\nRULE Shared.\nCLOSED\n', { 'agents/own.book': 'AGENT Independent\nFROM @Void\nRULE Only mine.\n' }), '@Independent');
    assert.deepEqual(optOut.chain, ['Independent']);
    assert.deepEqual(texts(optOut), ['Only mine.']);

    // A removed knowledge reference and DELETE in a descendant are respected.
    const withdrawn = await resolveEffectiveAgent(await project('AGENT Adam\nFROM @Void\nKNOWLEDGE https://ptbk.io/book/external-action-impact.book\nCLOSED\n', { 'agents/own.book': 'AGENT Without Link\nDELETE KNOWLEDGE https://ptbk.io/book/external-action-impact.book\n' }), '{Without Link}');
    assert.ok(!texts(withdrawn).some((text) => text.includes('ptbk.io')), 'a project may withdraw the source');

    // No Adam yet: the engine expertise stays usable and the gap is reported, with no substituted foundation.
    const orphan = await resolveEffectiveAgent(await project(undefined), '@Expert');
    assert.deepEqual(orphan.chain, ['Expert']);
    assert.ok(orphan.diagnostics.some((diagnostic) => diagnostic.severity === 'warning' && /inherits this project's Adam, which is not available/.test(diagnostic.message)));
    assert.ok(!orphan.diagnostics.some((diagnostic) => diagnostic.severity === 'error'));
});

test('repair deadlock: Fixer repair work runs despite a problematic MODEL inherited from Adam; other work stays blocked', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM @Void\nMODEL Use Claude Opus 5.5 or a newer Opus model.\nRULE Be careful.\n',
        'agents/.core/fixer.book': 'AGENT Fixer\nFROM @Adam\nGOAL Solve problems.\n',
        'agents/dev.book': 'AGENT Developer\nRULE Write tests.\n',
    });
    const catalog = await AgentCatalog.load(root);
    const fixer = await resolveEffectiveAgent(catalog, '@Fixer');
    assert.deepEqual(
        fixer.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.commitment, diagnostic.severity]),
        [['agents/.core/adam.book', 'MODEL', 'error']],
        'the inherited prose MODEL is one error, tagged as MODEL content',
    );
    const codex = { type: 'HARNESS', variant: 'OPENAI_CODEX', name: 'openai-codex', isEnabled: true };
    // A stand-in pool with one usable Codex instance at the official endpoint.
    const pool = {
        rejectsModel: async () => false,
        models: async () => ['gpt-x'],
        instance: () => codex,
        instancesFor: () => [codex],
        enabled: () => ['openai-codex'],
        select: () => codex,
        inspectionOf: () => ({ usable: true, summary: 'Ready.' }),
        inspection: () => ({ usable: true, summary: 'Ready.' }),
        baseUrl: () => undefined,
        localRoute: () => undefined,
    };
    const context = { catalog, pool, settings: {} };
    const task = (agent, origin) =>
        readTaskBook({
            source: `TASK Work\nTASK AGENT @${agent}\nMODEL harness=OPENAI_CODEX model=gpt-x thinking=medium runtime=official\n${origin ? `TASK ORIGIN ${origin}\n` : ''}`,
            path: join(root, 'tasks', 'work.book'),
            relativePath: 'tasks/work.book',
            order: 0,
            timeZone: 'UTC',
        });
    const repair = await resolveRoute(task('Fixer', 'maintenance: router bootstrap'), context);
    assert.equal(repair.kind, 'routable', `the repair is not blocked by what it repairs: ${repair.reason ?? ''}`);
    assert.equal(repair.selection.model, 'gpt-x', 'the repair runs with its own MODEL');
    const ordinary = await resolveRoute(task('Developer'), context);
    assert.equal(ordinary.kind, 'blocked');
    assert.match(ordinary.reason, /adam\.book: MODEL: "Use Claude Opus .*" is prose/);
    assert.equal((await resolveRoute(task('Fixer'), context)).kind, 'blocked', "Fixer's ordinary work still waits for the repair");
});

/** Supplies two independent configured harnesses with controllable availability and connection-scoped model catalogs. */
function recoveryRoutingPool() {
    const codex = { type: 'HARNESS', variant: 'OPENAI_CODEX', name: 'codex-fixture', isEnabled: true };
    const claude = { type: 'HARNESS', variant: 'CLAUDE_CODE', name: 'claude-fixture', isEnabled: true };
    const tools = [codex, claude];
    const available = new Set(tools.map((tool) => tool.name));
    const variants = { 'openai-codex': codex, 'claude-code': claude };
    const models = { [codex.name]: ['gpt-fixture'], [claude.name]: ['claude-fixture'] };
    const instancesFor = (id, runtime) => (!runtime || runtime === 'default' || runtime === 'official') && variants[id] ? [variants[id]] : [];
    const modelList = (name) => models[variants[name]?.name ?? name] ?? [];
    return {
        codex,
        claude,
        available,
        pool: {
            enabled: () => Object.keys(variants),
            instancesFor,
            instance: (name) => tools.find((tool) => tool.name === name),
            inspectionOf: (name) => ({ usable: available.has(name), summary: available.has(name) ? 'Ready.' : 'Temporarily unavailable.' }),
            models: async (name) => modelList(name),
            defaults: async (name) => ({ model: modelList(name)[0], thinkingLevel: 'medium' }),
            rejectsModel: async (name, model) => !modelList(name).includes(model),
            select: (id, options = {}) => instancesFor(id, options.runtime).find((tool) => (!options.tool || options.tool === tool.name) && available.has(tool.name) && (!options.model || modelList(tool.name).includes(options.model))),
            modelLocality: () => 'cloud',
            baseUrl: () => undefined,
            localRoute: () => undefined,
        },
    };
}

test('repair deadlock: a legacy maintenance Book without MODEL waits for resources, then routes without Router', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM @Void\nMODEL *\n',
        'agents/.core/fixer.book': 'AGENT Fixer\nFROM @Adam\nMODEL harness=CLAUDE_CODE runtime=official\nGOAL Repair problems.\n',
        'agents/.core/router.book': 'AGENT Router\nFROM @Adam\nMODEL harness=OPENAI_CODEX\n',
    });
    const catalog = await AgentCatalog.load(root);
    const { pool, available, codex, claude } = recoveryRoutingPool();
    const context = { catalog, pool, settings: {} };
    const task = (origin, model = '') => readTaskBook({ source: `TASK Repair\nTASK AGENT @Fixer\n${model}${origin ? `TASK ORIGIN ${origin}\n` : ''}`, path: join(root, 'tasks', 'repair.book'), relativePath: 'tasks/repair.book', order: 0, timeZone: 'UTC' });
    available.clear();
    assert.equal((await resolveRoute(task('maintenance: router bootstrap'), context)).kind, 'blocked', 'a temporary outage of every enabled harness is recoverable');
    const enabled = pool.enabled;
    pool.enabled = () => [];
    assert.equal((await resolveRoute(task('maintenance: router bootstrap'), context)).kind, 'blocked', 'no enabled harness is a resource wait, not irreparable failure');
    pool.enabled = enabled;
    available.add(codex.name);
    const waiting = await resolveRoute(task('maintenance: router bootstrap'), context);
    assert.equal(waiting.kind, 'blocked', 'the available but prohibited Codex must not be used by Fixer');
    available.add(claude.name);
    for (const origin of ['maintenance: router bootstrap', 'maintenance: project health', 'maintenance: impossible execution of {A}']) {
        const repair = await resolveRoute(task(origin), context);
        assert.equal(repair.kind, 'routable', `${origin}: ${repair.reason ?? ''}`);
        assert.equal(repair.selection.harness, 'claude-code');
        assert.match(repair.selection.sources.model, /independent maintenance routing/);
    }
    assert.equal((await resolveRoute(task(undefined), context)).kind, 'needs-assignment', 'ordinary Fixer work still uses Router when no degraded fallback is requested');
    assert.equal((await resolveRoute(task('maintenance: router bootstrap', 'MODEL harness=OPENAI_CODEX\n'), context)).kind, 'incompatible', 'a contradictory task MODEL is never replaced');
    assert.equal((await resolveRoute(task('maintenance: router bootstrap', 'MODEL this is not a valid requirement\n'), context)).kind, 'blocked', 'invalid task-level MODEL is never guessed');
});

test('degraded routing: a known agent may use compatible defaults but never guess an agent, priority, or requirement', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM @Void\nMODEL *\n',
        'agents/researcher.book': 'AGENT Researcher\nFROM @Adam\nGOAL Research public information.\n',
    });
    const context = { catalog: await AgentCatalog.load(root), pool: recoveryRoutingPool().pool, settings: {} };
    const task = (body) => readTaskBook({ source: `TASK Research\n${body}\n`, path: join(root, 'tasks', 'research.book'), relativePath: 'tasks/research.book', order: 0, timeZone: 'UTC' });
    const options = { allowDefaultAssignment: true };
    const knownAgent = task('TASK AGENT @Researcher\nMODEL model=claude-fixture');
    assert.equal((await resolveRoute(knownAgent, context)).kind, 'needs-assignment', 'healthy Router scheduling is unchanged');
    const fallback = await resolveRoute(knownAgent, context, options);
    assert.equal(fallback.kind, 'routable', fallback.reason);
    assert.equal(fallback.selection.harness, 'claude-code', 'the first harness with an incompatible catalog is skipped');
    assert.equal(fallback.selection.model, 'claude-fixture');
    assert.match(fallback.selection.sources.model, /Router unavailable/);
    assert.equal(knownAgent.routing.model.rows[0].harness, undefined, 'the original task constraint is not rewritten');
    const metadata = await resolveRoute(task('TASK AGENT @Researcher\nMODEL provider=Anthropic origin=USA runtime=official'), context, options);
    assert.equal(metadata.kind, 'routable', metadata.reason);
    assert.equal(metadata.selection.harness, 'claude-code');
    const selector = await resolveRoute(task('TASK AGENT @Researcher\nTASK RUNNER claude'), context, options);
    assert.equal(selector.kind, 'routable', selector.reason);
    assert.equal(selector.selection.harness, 'claude-code', 'legacy runner selectors still apply to deterministic fallback');
    const select = context.pool.select;
    context.pool.select = (id, request) => id === 'openai-codex' ? undefined : select(id, request);
    const laterCandidate = await resolveRoute(task('TASK AGENT @Researcher'), context, options);
    assert.equal(laterCandidate.kind, 'routable', laterCandidate.reason);
    assert.equal(laterCandidate.selection.harness, 'claude-code', 'if an apparently compatible connection cannot actually serve its model, keep trying');
    context.pool.select = select;
    assert.equal((await resolveRoute(task('MODEL *'), context, options)).kind, 'needs-assignment');
    assert.equal((await resolveRoute(task('TASK AGENT @Researcher\nTASK PRIORITY when the moon is full'), context, options)).kind, 'needs-assignment');
    assert.notEqual((await resolveRoute(task('TASK AGENT @Researcher\nMODEL runtime=local'), context, options)).kind, 'routable', 'local-only work must not be routed to a hosted model');
    assert.notEqual((await resolveRoute(task('TASK AGENT @Researcher\nMODEL provider=UnknownManufacturer'), context, options)).kind, 'routable');
});

test('queue recovery: Router outage keeps known agents and legacy Fixer moving, but respects schedule, dependency and claims', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM @Void\nMODEL *\n',
        'agents/.core/fixer.book': 'AGENT Fixer\nFROM @Adam\nMODEL harness=CLAUDE_CODE runtime=official\n',
        'agents/.core/router.book': 'AGENT Router\nFROM @Adam\nMODEL harness=OPENAI_CODEX model=gpt-fixture thinking=medium runtime=official\n',
        'agents/researcher.book': 'AGENT Researcher\nFROM @Adam\nGOAL Research public information.\n',
    });
    const settings = resolveSettings({ file: { execution: { isCommitEnabled: false }, timezone: 'UTC' } });
    const { pool, available, codex, claude } = recoveryRoutingPool();
    const context = { catalog: await AgentCatalog.load(root), pool, settings };
    const task = (name, body) => readTaskBook({ source: `TASK ${name}\n${body}\n`, path: join(root, 'tasks', `${name}.book`), relativePath: `tasks/${name}.book`, order: 0, timeZone: 'UTC' });
    const now = Date.parse('2026-12-19T12:00:00Z');
    const work = task('Research', 'TASK AGENT @Researcher');
    const repair = task('Repair', 'TASK AGENT @Fixer\nTASK ORIGIN maintenance: router bootstrap');
    const unknown = task('Unassigned', 'GOAL Find opportunities.');
    const future = task('Future', 'TASK AGENT @Researcher\nTASK AFTER 2027-01-01');
    const dependency = task('Dependent', 'TASK AGENT @Researcher\nTASK DEPENDS ON {Unassigned}');
    const assignment = task('AssignResearch', 'TASK AGENT @Router\nTASK ORIGIN assignment for {Research}');
    const tasks = [work, repair, unknown, future, dependency, assignment];
    const evaluate = async (routing, protectedKeys = new Set()) => await evaluateQueue(tasks, {
        now, timeZone: 'UTC', activeKeys: protectedKeys, awaitingUser: new Map(), recovery: new Map(), uncommittedSources: new Set(), activation: () => now,
        assignmentFor: await routing.assignments(tasks, protectedKeys, new Set()), route: async (target) => routing.isObsoleteAssignment(target) ? { kind: 'routable' } : await routing.route(target),
    });
    available.clear();
    available.add(claude.name);
    let routing = new QueueRouting(context, join(root, 'tasks'), 'UTC');
    let evaluated = await evaluate(routing);
    const readiness = (name) => evaluated.find(({ task }) => task.title === name).readiness.kind;
    assert.equal(readiness('Research'), 'ready', 'unstarted inaccessible assignment does not block the compatible agent');
    assert.equal(readiness('Repair'), 'ready', 'Fixer is not routed by Router');
    assert.equal(readiness('Unassigned'), 'needs-assignment', 'no agent is invented');
    assert.match(evaluated.find(({ task }) => task.title === 'Unassigned').readiness.reason, /Router is unavailable/);
    assert.equal(readiness('Future'), 'waiting-until');
    assert.equal(readiness('Dependent'), 'waiting-dependency');
    assert.equal(readiness('AssignResearch'), 'blocked');
    assert.deepEqual(new Set(selectCandidates(evaluated, now, { assignable: false }).map(({ task }) => task.title)), new Set(['Research', 'Repair']));
    // The exact same selection is still executable at the claim boundary, not just marked ready in the UI.
    const agenda = new Agenda({ project: projectAt(root), mode: 'maintenance', instanceId: 'queue-recovery-fixture', env: process.env, cli: {}, persistent: false });
    agenda.catalog = context.catalog;
    agenda.pool = pool;
    agenda.settings = settings;
    t.mock.method(agenda, 'buildWorkItem', async (task, route) => ({ task, route }));
    const execute = t.mock.method(agenda, 'execute', async () => undefined);
    for (const candidate of selectCandidates(evaluated, now, { assignable: false })) await agenda.startTask(candidate, {}, true);
    assert.deepEqual(execute.mock.calls.map(({ arguments: [item] }) => [item.task.title, item.route.selection.harness]).sort(), [['Repair', 'claude-code'], ['Research', 'claude-code']]);

    routing = new QueueRouting(context, join(root, 'tasks'), 'UTC');
    evaluated = await evaluate(routing, new Set([assignment.key]));
    assert.equal(readiness('Research'), 'assigning', 'an actual assignment claim cannot be bypassed');
    routing = new QueueRouting(context, join(root, 'tasks'), 'UTC');
    evaluated = await evaluate(routing, new Set([work.key]));
    assert.equal(readiness('AssignResearch'), 'blocked', 'an active target cannot be rerouted');
    assert.match(evaluated.find(({ task }) => task.title === 'AssignResearch').readiness.reason, /current run/);

    available.add(codex.name);
    routing = new QueueRouting(context, join(root, 'tasks'), 'UTC');
    evaluated = await evaluate(routing);
    assert.equal(readiness('Research'), 'assigning', 'healthy Router resumes normal assignment');
    assert.equal(readiness('AssignResearch'), 'ready');
    assert.equal(readiness('Unassigned'), 'needs-assignment');
    assert.doesNotMatch(evaluated.find(({ task }) => task.title === 'Unassigned').readiness.reason, /Router is unavailable/);
    assert.equal((await routing.probe()).route.kind, 'routable');
    const resumed = await agenda.resumeRoute(work, 'Researcher', { routing: { harness: 'claude-code', tool: claude.name, model: 'claude-fixture', thinkingLevel: 'medium', runtime: 'official' } });
    assert.equal(resumed.kind, 'routable');
    assert.equal(resumed.selection.model, 'claude-fixture', 'a recorded degraded selection is not replaced when Router returns');
    const closed = { ...work, status: 'done' };
    await routing.assignments([closed, assignment], new Set(), new Set());
    assert.equal(routing.isObsoleteAssignment(assignment), true, 'closed target needs no paid assignment turn');
    // Persist the obsolete assignment and a genuinely closed target. Its deterministic completion is not operator dirt.
    await files(root, { 'tasks/Research.book': 'TASK Research\nTASK AGENT @Researcher\nTASK DONE 2026-12-19T10:00:00Z\n', 'tasks/AssignResearch.book': 'TASK AssignResearch\nTASK AGENT @Router\nTASK ORIGIN assignment for {Research}\n' });
    agenda.catalog = await AgentCatalog.load(root);
    const saved = (await agenda.readQueue()).tasks.find((task) => task.title === 'AssignResearch');
    await agenda.startTask({ task: saved, readiness: { kind: 'ready' }, rank: 0 }, { id: 'obsolete-assignment' });
    assert.match(await readFile(saved.source.path, 'utf8'), /TASK DONE/);
    assert.match(await readFile(saved.source.path, 'utf8'), /no routing is needed/);
    assert.equal(Object.hasOwn(await agenda.state.readOwnedUncommitted(), saved.source.relativePath), true);
    assert.equal(execute.mock.callCount(), 2, 'obsolete assignment did not start a harness');
});

test('queue recovery: a Router repair created without any usable harness is deduplicated and can run after recovery', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM @Void\nMODEL *\n',
        'agents/.core/fixer.book': 'AGENT Fixer\nFROM @Adam\nMODEL harness=CLAUDE_CODE runtime=official\n',
        'agents/.core/router.book': 'AGENT Router\nFROM @Adam\nMODEL harness=OPENAI_CODEX model=gpt-fixture thinking=medium runtime=official\n',
    });
    await mkdir(join(root, 'tasks'), { recursive: true });
    const { pool, available, claude } = recoveryRoutingPool();
    const settings = resolveSettings({ file: { execution: { isCommitEnabled: false }, timezone: 'UTC' } });
    const catalog = await AgentCatalog.load(root);
    const agenda = new Agenda({ project: projectAt(root), mode: 'maintenance', instanceId: 'router-repair-fixture', env: process.env, cli: {}, persistent: false });
    agenda.catalog = catalog;
    agenda.settings = settings;
    agenda.pool = pool;
    available.clear();
    const context = { catalog, pool, settings };
    const probe = await new QueueRouting(context, join(root, 'tasks'), 'UTC').probe();
    assert.equal(probe.route.kind, 'blocked');
    await agenda.routerProblem(probe);
    agenda.catalog = await AgentCatalog.load(root);
    await agenda.routerProblem(probe);
    agenda.catalog = await AgentCatalog.load(root);
    const repairs = (await agenda.readQueue()).tasks.filter((task) => task.origin === 'maintenance: router bootstrap');
    assert.equal(repairs.length, 1, 'a persisted legacy/unfinished repair is reused rather than recreated indefinitely');
    const repair = repairs[0];
    assert.equal(repair.routing.model.explicit, false, 'do not pin the repair to an arbitrary unavailable or conflicting tool');
    assert.equal((await resolveRoute(repair, { ...context, catalog: agenda.catalog })).kind, 'blocked');
    available.add(claude.name);
    const route = await resolveRoute(repair, { ...context, catalog: agenda.catalog });
    assert.equal(route.kind, 'routable');
    assert.equal(route.selection.harness, 'claude-code', 'the original repair can run when a compatible tool becomes available');
});

test('queue recovery: partial Router bootstraps itself even when a saved assignment requires a model', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        'agents/.core/adam.book': 'AGENT Adam\nFROM @Void\nMODEL *\n',
        'agents/.core/router.book': 'AGENT Router\nFROM @Adam\nMODEL harness=OPENAI_CODEX runtime=official\n',
    });
    const context = { catalog: await AgentCatalog.load(root), pool: recoveryRoutingPool().pool, settings: {} };
    const routing = new QueueRouting(context, join(root, 'tasks'), 'UTC');
    const task = readTaskBook({ source: 'TASK Assign work\nTASK AGENT @Router\nTASK ORIGIN assignment for {Work}\n', path: join(root, 'tasks', 'assignment.book'), relativePath: 'tasks/assignment.book', order: 0, timeZone: 'UTC' });
    assert.equal((await routing.probe()).route.kind, 'routable');
    assert.equal((await routing.route(task)).kind, 'routable', 'no recursive assignment for the assignment');
});

test('reference examples: @ and brace forms everywhere, normalized names, built-ins first, then agents/, project, ignored content', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await files(root, {
        '.gitignore': 'node_modules/\n',
        'agents/.core/adam.book': 'AGENT Adam\n\nFROM @Void\n\nRULE Never claim work you did not verify, and report blockers honestly.\nRULE …\nCLOSED\n',
        'agents/.core/teacher.book': 'AGENT Teacher\n\nFROM @Expert\n\nRULE …\nCLOSED\n',
        'agents/developer.book': 'AGENT Developer\n\nNOTE This is not needed because its implicitly FROM @Adam\n\nTURN TO When you need to write `book` language consult with @Expert\nRULE …\nCLOSED\n',
        'agents/frontend-developer.book': 'AGENT Frontend Developer\n\nFROM @Developer\nKNOWLEDGE …\nCLOSED\n',
        'agents/ux-designer.book': 'AGENT Ux Designer\n\nTURN TO When you need to write `book` language consult with @Expert, to do the frontend tasks consult with {Frontend Developer}\nKNOWLEDGE …\nCLOSED\n',
        'agents/template-writer.book': 'AGENT Template Writer\n\nTURN TO Fill {{Frontend Developer}} placeholders yourself; ask @Expert about syntax.\nCLOSED\n',
        'tasks/frontend-developer.book': 'TASK Frontend Developer\n',
        'docs/frontend-copy.book': 'AGENT Frontend Developer\nRULE shadowed by agents/\n',
        'node_modules/pkg/frontend.book': 'AGENT Frontend Developer\nRULE shadowed twice\n',
        'node_modules/pkg/designer.book': 'AGENT Design System Keeper\nRULE only in a dependency\n',
    });
    const catalog = await AgentCatalog.load(root);
    for (const reference of ['@Void', '@Null', '{Void}', '{Null}', '@Expert', '{Expert}', '@User', '{User}']) assert.equal((await catalog.resolve(reference)).kind, 'system-agent', reference);
    assert.equal((await catalog.resolve('@Adam')).definition.relativePath, (await catalog.resolve('{Adam}')).definition.relativePath, '@Adam and {Adam} are the same reference');
    for (const reference of ['{Frontend Developer}', '{FrontendDeveloper}', '{frontend Developer}', '{Frontend_Developer}', '{-Fronténd Developer}', '@FrontendDeveloper']) {
        const resolved = await catalog.resolve(reference);
        assert.equal(resolved.kind, 'agent', reference);
        assert.equal(resolved.definition.relativePath, 'agents/frontend-developer.book', `${reference} resolves in agents/ before the tasks/, project and node_modules copies`);
    }
    for (const reference of ['{{Adam}}', '{{Frontend Developer}}', '{{Expert}}']) assert.equal((await catalog.resolve(reference)).kind, 'invalid', `${reference} is not a reference`);
    assert.deepEqual((await resolveEffectiveAgent(catalog, '@Adam')).chain, ['Adam'], 'FROM @Void ends inheritance');
    assert.deepEqual((await resolveEffectiveAgent(catalog, '@Teacher')).chain, ['Teacher', 'Expert', 'Adam'], 'Teacher receives project Adam through Expert');
    const developer = await resolveEffectiveAgent(catalog, '@Developer');
    assert.deepEqual(developer.chain, ['Developer', 'Adam'], 'implicit Adam; the NOTE text is not a FROM');
    assert.deepEqual(teamReferences(developer), ['@Expert']);
    assert.deepEqual((await resolveEffectiveAgent(catalog, '{Frontend Developer}')).chain, ['Frontend Developer', 'Developer', 'Adam']);
    const designer = await resolveEffectiveAgent(catalog, '{UX Designer}');
    assert.deepEqual(teamReferences(designer), ['@Expert', '{Frontend Developer}']);
    assert.deepEqual(teamReferences(await resolveEffectiveAgent(catalog, '{Template Writer}')), ['@Expert'], 'double-brace text in TURN TO is not a teammate');
    assert.equal(designer.learning.open, false);
    assert.equal((await catalog.resolve('{Design System Keeper}')).definition.tier, 4, 'Git-ignored content is the last tier');
    assert.deepEqual((await validateAgents(catalog)).filter((diagnostic) => diagnostic.severity === 'error'), []);
    assert.match(ADAM_BOOK, /^FROM @Void$/m, 'supplied defaults use the @ form');
    assert.match(ADAM_BOOK, /CLOSED\n$/);
    assert.match(TEACHER_BOOK, /^FROM @Expert$/m);
});

test('configuration precedence: plugin/engine defaults < ptbk.json < CLI < runtime; explicit false/null kept; no legacy environment fallback', () => {
    const resolved = resolveSettings({
        file: { routing: { harness: 'CLAUDE_CODE', defaultAgent: 'Planner' }, execution: { isCommitEnabled: false, check: null, waitAfterError: '5m', checkBefore: 'yes and fail' }, server: { port: 4100 }, unknownKey: true },
        env: { PTBK_HARNESS: 'openai-codex', PTBK_MODEL: 'env-model', PTBK_THINKING_LEVEL: 'high' },
        cli: { 'server.port': 4200 },
        runtime: { 'execution.waitBetweenPrompts': 60_000 },
    });
    assert.equal(resolved.values['execution.checkBefore'], 'yes-and-fail', 'canonical enum values are read in any spelling');
    assert.equal(resolved.sources['execution.checkBefore'], 'ptbk.json');
    assert.equal(resolved.values['routing.defaultAgent'], 'Planner');
    assert.ok(!Object.hasOwn(resolved.values, 'routing.harness') && !Object.hasOwn(resolved.values, 'routing.model'), 'model/harness defaults are plugin-owned, not settings');
    assert.ok(Object.values(resolved.sources).every((source) => source !== 'environment'), 'PTBK_HARNESS/PTBK_MODEL/PTBK_THINKING_LEVEL no longer fill defaults');
    assert.ok(resolved.diagnostics.some((diagnostic) => diagnostic.location === 'ptbk.json › routing.harness' && diagnostic.severity === 'warning' && /superseded/.test(diagnostic.message)), 'an unmigrated routing default is diagnosed, not used');
    assert.equal(resolved.values['execution.isCommitEnabled'], false);
    assert.equal(resolved.values['execution.check'], null);
    assert.equal(resolved.values['execution.waitAfterError'], 300_000);
    assert.equal(resolved.values['server.port'], 4200);
    assert.equal(resolved.sources['server.port'], 'cli');
    assert.equal(resolved.values['execution.waitBetweenPrompts'], 60_000);
    assert.equal(resolved.values['execution.repairAttempts'], 3);
    assert.equal(resolved.values.isAutoSync, false, 'automatic synchronization defaults off');
    assert.ok(resolved.diagnostics.some((diagnostic) => /unknownKey/.test(diagnostic.location) && diagnostic.severity === 'warning'));
    const invalid = resolveSettings({ file: { execution: { gitChanges: 'sometimes' }, tools: [{ type: 'HARNESS', variant: 'OPENAI_CODEX', name: 'company', authentication: 'API_KEY', apiKey: 'sk-secret' }] } });
    assert.ok(invalid.diagnostics.some((diagnostic) => diagnostic.location.includes('execution.gitChanges') && diagnostic.severity === 'error'));
    assert.ok(invalid.diagnostics.some((diagnostic) => /environment reference/.test(diagnostic.message) && !diagnostic.message.includes('sk-secret')), 'an inline key is invalid and never echoed');
    assert.equal(invalid.tools.length, 0, 'an invalid tool is not usable');
});

test('saving settings preserves unknown keys and writes durations readably', async (t) => {
    const root = await temporaryDirectory(t);
    const project = projectAt(root);
    await writeFile(project.configPath, JSON.stringify({ promptbookVersion: ENGINE_VERSION, custom: { keep: true }, execution: { check: 'npm test' } }, null, 4));
    assert.equal(await updateProjectConfig(project, { settings: { 'execution.waitAfterError': 90_000, 'execution.checkBefore': 'yes-and-fix' } }), true);
    const saved = JSON.parse(await readFile(project.configPath, 'utf8'));
    assert.deepEqual(saved.custom, { keep: true });
    assert.equal(saved.execution.check, 'npm test');
    assert.equal(saved.execution.waitAfterError, '1m30s');
    assert.equal(saved.execution.checkBefore, 'YES_AND_FIX', 'fixed enum values are saved canonically');
    assert.equal(await updateProjectConfig(project, { settings: { 'execution.waitAfterError': 90_000 } }), false, 'unchanged content is not rewritten');
    const settings = await loadSettings(project);
    assert.equal(settings.values['execution.waitAfterError'], 90_000);
    await git(root, ['--version']);
});
