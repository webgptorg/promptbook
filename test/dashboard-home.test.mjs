import assert from 'node:assert/strict';
import { buildActionView } from '../dist/engine/action-impact.js';
import { test } from 'node:test';
import { headerRows, homeLayout, homeTiles, renderHome, renderPage, tileAttention, tileLines } from '../dist/ui/dashboard-home.js';
import { renderStatusPretty, renderStatusRaw } from '../dist/ui/status-view.js';
import { keepSelection, pageBody, pageForTile, pageItemKeys } from '../dist/ui/dashboard-pages.js';
import { createStyle, stringWidth, stripAnsi } from '../dist/ui/ansi.js';
import { renderBriefMarkdown } from '../dist/ui/brief-markdown.js';
import { createTerminalProfile } from '../dist/ui/terminal.js';

/**
 * A terminal profile of a given size (pretty, interactive, colorless so text can be compared).
 */
function terminal(columns, rows, change = {}) {
    const stdout = { isTTY: true, columns, rows, hasColors: () => false, write: () => true };
    const profile = createTerminalProfile({ stdout, stdin: { isTTY: true }, env: { TERM: 'xterm-256color', NO_COLOR: '1' } });
    return { ...profile, unicode: true, columns: () => columns, rows: () => rows, ...change };
}

/**
 * A representative snapshot with long identifiers, URLs and work in progress.
 */
function snapshot(change = {}) {
    return {
        revision: 4,
        observedAt: new Date().toISOString(),
        project: { name: 'birds', path: `/home/${'very-long-directory/'.repeat(8)}birds` },
        engine: { version: '0.119.0-33', installation: '/usr/lib/node_modules/ptbk', scope: 'global' },
        service: { mode: 'daemon', state: 'running', pid: 4242, instanceId: 'abcdef123456', startedAt: new Date().toISOString(), persistent: true, commitMode: 'commit', stopRequested: false, lifecycle: { revision: 1, settling: false, shutdown: false, cancellable: false, restartable: true }, pauseReasons: [] },
        phase: 'executing',
        current: { taskRef: 'tasks/x.book', taskTitle: `Write ${'a very long task title '.repeat(10)}`, kind: 'task', agent: { name: 'Developer', key: 'developer', activity: 'working', face: '', gesture: '', hue: 0 }, harness: 'openai-codex', harnessName: 'OpenAI Codex', modelSource: 'default', phase: 'executing', attempt: 1, attemptBudget: 3, startedAt: new Date().toISOString() },
        health: { status: 'ok', summary: 'System OK', intervalMs: 30000, limits: { disk: 500, memory: 512, source: 'engine defaults' }, disk: { freeMiB: 20000, paths: [] }, memory: { availableMiB: 8000 }, cpu: { cores: 8, load1: 1, state: 'normal' }, network: { state: 'reachable' }, incidents: [], remediation: { cache: { path: '.ptbk/tmp' }, swap: { supported: false, note: '' } } },
        tools: { items: [{ name: 'codex', type: 'HARNESS', variant: 'OPENAI_CODEX', variantLabel: 'OpenAI Codex', order: 1, isEnabled: true, state: 'usable', summary: 'Ready', inUse: true, fields: {} }], problems: [] },
        queue: [{ ref: 'a', title: 'Next', readiness: 'ready', reason: 'Ready', priority: 0, source: 'tasks/a.book' }],
        queueTotal: 1,
        results: { completed: 2, failed: 0, recent: [] },
        chats: { waiting: [], unread: 0, total: 0, recent: [] },
        blockers: [],
        errors: [],
        activity: Array.from({ length: 80 }, (_, index) => ({ at: new Date().toISOString(), text: `activity line ${index}`, level: 'info' })),
        agents: [{ name: 'Developer', key: 'developer', activity: 'working', face: '', gesture: '', hue: 0 }, { name: 'Expert', key: 'expert', activity: 'idle', face: '', gesture: '', hue: 0, role: 'engine' }],
        harnesses: [],
        settings: [],
        localApi: { state: 'ready', url: 'http://127.0.0.1:3000/', port: 3000 },
        app: { state: 'unlinked', dashboardUrl: 'https://app.ptbk.io', engineId: 'abcdefghijklmnopqrstuvwxyz', fingerprint: 'ABCD-EFGH-JKMN-PQRS-TVWX', relays: [], browserAccess: 'unavailable' },
        ...change,
    };
}

const view = (change = {}) => ({ focus: 'harnesses', attention: new Map(), frame: 0, legend: ' Q leave', ...change });

test('the home screen fits standard, narrowed and fullscreen terminals completely, without scrolling', () => {
    for (const [columns, rows] of [[120, 30], [80, 24], [100, 25], [60, 18], [200, 50], [140, 40], [50, 14]]) {
        const lines = renderHome(snapshot(), terminal(columns, rows), view());
        assert.equal(lines.length, rows, `${columns}x${rows}: exactly the surface height`);
        for (const line of lines) assert.ok(stringWidth(line) <= columns, `${columns}x${rows}: no line wider than the terminal`);
        const text = lines.map(stripAnsi).join('\n');
        for (const title of ['Harnesses', 'System', 'Health', 'Chats', 'Tasks', 'Agents', 'Tools', 'Wallet', 'App']) assert.match(text, new RegExp(`\\b${title}\\b`), `${columns}x${rows}: ${title} is visible`);
        assert.doesNotMatch(text, /Results/, `${columns}x${rows}: no standalone Results/Activity tile`);
        const header = headerRows(rows);
        if (header === 2) {
            assert.match(stripAnsi(lines[0]), /^ {2}(Promptbook · )?ptbk {3}birds\b/, `${columns}x${rows}: the full-width Promptbook/ptbk and project identity heads the screen`);
            assert.match(stripAnsi(lines[1]), /^━+$/, `${columns}x${rows}: a heavy rule completes the two-row identity band`);
        } else assert.match(stripAnsi(lines[0]), /^━━ {2}(Promptbook · )?ptbk {2}━━ birds .*━━$/, `${columns}x${rows}: a short surface keeps one compact identity row`);
        for (const line of lines.slice(0, header)) {
            assert.equal(stringWidth(line), columns, `${columns}x${rows}: the header band fills the width`);
            assert.doesNotMatch(stripAnsi(line), /[╭╮│╔╗║]/, `${columns}x${rows}: the header is not another bordered tile`);
            assert.doesNotMatch(stripAnsi(line), /running|paus|stopp/, `${columns}x${rows}: lifecycle state stays in the tiles, not in the identity header`);
        }
        const layout = homeLayout(homeTiles(snapshot()), columns, rows, 1);
        assert.ok(layout.brief >= 1 || header === 1, `${columns}x${rows}: the brief keeps at least one row on ordinary surfaces`);
        assert.match(stripAnsi(lines.slice(0, header + layout.brief).join("\n")), /project brief|This engine does/, `${columns}x${rows}: the brief (or its beginning, here honestly unavailable) follows the identity`);
        if (layout.kind === 'grid') assert.match(stripAnsi(lines[header + layout.brief]), /^╔/, `${columns}x${rows}: the tile grid (focused tile first) starts right below the header and brief`);
        assert.doesNotMatch(text, /0\.119\.0-33|very-long-directory|trycloudflare/, 'version, path and URLs live on pages, not on the root');
    }
    assert.equal(homeLayout(homeTiles(snapshot()), 120, 30).kind, 'grid');
    assert.ok(homeLayout(homeTiles(snapshot()), 200, 50).rows[0].length > homeLayout(homeTiles(snapshot()), 80, 24).rows[0].length, 'wider surfaces use more columns');
    // One line per tile below the identity rows and one brief row, above the legend: the threshold follows the domains.
    const listRows = homeTiles(snapshot()).length + 3;
    const shortRows = listRows + (headerRows(listRows) === 2 ? 1 : 0);
    assert.equal(homeLayout(homeTiles(snapshot()), 70, shortRows).kind, 'list', 'short surfaces fall back to one line per tile');
    assert.equal(homeLayout(homeTiles(snapshot()), 70, shortRows).brief, 1, 'the list keeps the brief');
    assert.equal(homeLayout(homeTiles(snapshot()), 25, 6).kind, 'tiny');
    assert.match(stripAnsi(renderHome(snapshot(), terminal(25, 6), view()).join('\n')), /too\s+small/);
    assert.ok(!homeTiles(snapshot()).includes('sync') && homeTiles(snapshot({ sync: { phase: 'idle', state: 'synchronized' } })).includes('sync'), 'Synchronization exists only while autosync is enabled');
});

test('attention is independent from focus and distinguishable from it; reduced motion keeps the meaning', () => {
    const waiting = snapshot({ chats: { waiting: [{ name: 'Question', messages: 2, agent: 'Developer', awaiting: { sender: 'Developer', text: 'Which feeder?' }, links: [] }], unread: 1, total: 1, recent: [] } });
    const first = tileAttention(waiting, 'chats');
    assert.equal(first.tone, 'warning');
    const more = tileAttention({ ...waiting, chats: { ...waiting.chats, waiting: [{ ...waiting.chats.waiting[0], messages: 3 }] } }, 'chats');
    assert.notEqual(more.key, first.key, 'a new message is a new attention event');
    assert.equal(tileAttention(snapshot(), 'chats'), undefined);

    const lines = renderHome(waiting, terminal(120, 30), view({ attention: new Map([['chats', 'new']]) })).map(stripAnsi).join('\n');
    assert.match(lines, /╔═ Harnesses/, 'focus stays where the operator left it');
    assert.match(lines, /▲ Chats/, 'the attention tile is marked');
    assert.doesNotMatch(lines, /╔═ ▲ Chats/);
    assert.match(lines, /1 needs attention/);
    const both = renderHome(waiting, terminal(120, 30), view({ focus: 'chats', attention: new Map([['chats', 'seen']]) })).map(stripAnsi).join('\n');
    assert.match(both, /╔═ ▲ Chats/, 'focus and attention are both visible on one tile');
    const reduced = renderHome(waiting, terminal(120, 30, { reducedMotion: true }), view({ attention: new Map([['chats', 'new']]) })).map(stripAnsi).join('\n');
    assert.match(reduced, /▲ Chats NEW/, 'without animation, unseen attention is labelled instead of blinking');

    // Attention means a concrete human action: an incident still being remedied automatically is only inspectable.
    const incident = { id: 'disk-hard-1', resource: 'disk', severity: 'hard', summary: 'Disk full', openedAt: new Date().toISOString(), pauses: true, remedy: 'Cleaning the owned project cache…' };
    assert.equal(tileAttention(snapshot({ health: { ...snapshot().health, status: 'hard', summary: 'Disk full', incidents: [incident] } }), 'health'), undefined);
    const exhausted = { ...incident, remedy: 'No disposable Promptbook cache to reclaim.', needsAction: 'Free disk space or add capacity on this host; no safe automatic cleanup remains.' };
    assert.deepEqual(tileAttention(snapshot({ health: { ...snapshot().health, status: 'hard', summary: 'Disk full', incidents: [exhausted] } }), 'health'), { key: 'disk-hard-1', tone: 'error', owners: ['Fixer'] }, 'Fixer owns system-originated requests');
    // Old errors, failed tasks, automatic waits and repairs do not ask anyone; a task question does.
    const quiet = snapshot({ errors: [{ at: new Date().toISOString(), summary: 'Harness crashed' }], queue: [{ ref: 'f', title: 'Failed', readiness: 'failed', reason: 'x', priority: 0, source: 'tasks/f.book' }], blockers: [{ kind: 'tools', title: 'Waiting for tools', reason: 'Quota', automatic: true }, { kind: 'setup', title: 'Router cannot route', reason: 'x', automatic: true }], tools: { ...snapshot().tools, waiting: { reason: 'Quota', action: 'Wait', automatic: true } } });
    for (const domain of ['harnesses', 'tasks', 'tools', 'system']) assert.equal(tileAttention(quiet, domain), undefined, `${domain}: inspectable without attention`);
    assert.ok(tileAttention(snapshot({ queue: [{ ref: 'q', title: 'Asks', readiness: 'awaiting-user', reason: 'x', priority: 0, source: 'tasks/q.book' }] }), 'tasks'), 'a task question is a genuine human request');
    assert.ok(tileAttention(snapshot({ blockers: [{ kind: 'harness', title: 'OpenAI Codex needs setup', reason: 'Signed out' }] }), 'harnesses'), 'a sign-in only the operator can do');
});

test('home click targets follow the exact grid and compact rows, not their gutters or the brief', () => {
    const state = snapshot({ sync: { phase: 'idle', state: 'synchronized' } });
    for (const [columns, rows] of [[180, 45], [80, 24], [55, 14]]) {
        const areas = new Map();
        const lines = renderHome(state, terminal(columns, rows), view(), {
            tile: (tile, bounds) => areas.set(tile, bounds),
            legend: (text) => text,
        });
        assert.deepEqual([...areas.keys()], homeTiles(state));
        for (const [tile, area] of areas) {
            const text = stripAnsi(lines[area.row]).slice(area.column, area.column + area.width);
            assert.match(text.trim(), /\S/, `${tile} has a visible label`);
            assert.ok(area.row >= headerRows(rows) && area.row + area.height <= rows - 1);
            assert.ok(area.column >= 0 && area.column + area.width <= columns);
            for (const other of areas.values()) {
                if (other !== area && other.row === area.row && other.column > area.column) {
                    assert.ok(area.column + area.width < other.column, 'the gap is outside either target');
                }
            }
        }
    }
    const seen = [];
    renderHome(state, terminal(25, 6), view(), { tile: (tile) => seen.push(tile), legend: (text) => text });
    assert.deepEqual(seen, [], 'collapsed tiles cannot be clicked');
});

test('content work comes first: the Tasks tile and status show supporting system work after it, muted', () => {
    const queue = [
        { ref: 'assign', title: 'Assign the welcome page', readiness: 'ready', reason: 'x', priority: 0, source: 'tasks/assign.book', purpose: 'operational' },
        { ref: 'write', title: 'Write the welcome page', readiness: 'ready', reason: 'x', priority: 0, source: 'tasks/write.book', purpose: 'content' },
    ];
    const view = snapshot({ queue });
    assert.match(tileLines(view, 'tasks', terminal(120, 30), 0).map(stripAnsi).join('\n'), /next Write the welcome page/, 'ready content work is "next" ahead of an earlier system task');
    const onlySystem = snapshot({ queue: [queue[0]] });
    assert.match(tileLines(onlySystem, 'tasks', terminal(120, 30), 0).map(stripAnsi).join('\n'), /next Assign the welcome page/, 'system work is "next" when nothing else is ready');
    const pretty = renderStatusPretty(view, terminal(120, 40)).map(stripAnsi).join('\n');
    assert.ok(pretty.indexOf('Write the welcome page') < pretty.indexOf('Assign the welcome page'), 'status lists content work before supporting system work');
    assert.match(renderStatusRaw(view), /Assign the welcome page \(assign\).*· operational work/, 'the raw status names the purpose');
});

test('focus is a double-line border and bold heading that never changes tile geometry', () => {
    // Compare only focus: fresh observations could cross a minute and legitimately change the header clock.
    const state = snapshot();
    const single = { '╔': '╭', '╗': '╮', '╚': '╰', '╝': '╯', '═': '─', '║': '│' };
    const normalized = (focus) => renderHome(state, terminal(120, 30), view({ focus })).map(stripAnsi).map((line) => line.replace(/[╔╗╚╝═║]/g, (char) => single[char]));
    const tiles = homeTiles(state);
    const reference = normalized('harnesses');
    for (const tile of tiles) {
        const lines = renderHome(state, terminal(120, 30), view({ focus: tile })).map(stripAnsi);
        assert.equal(lines.filter((line) => /[╔╗╚╝]/.test(line)).length, 2, `${tile}: exactly one tile has the double border`);
        assert.deepEqual(normalized(tile), reference, `${tile}: moving focus changes no size, position or content`);
    }
    // With colors the focused heading is bold and the others are not; the border alone is visible without color.
    const colored = { ...terminal(120, 30), style: { ...terminal(120, 30).style, bold: (text) => `<b>${text}</b>` } };
    const text = renderHome(state, colored, view({ focus: 'system' })).join('\n');
    assert.match(text, /<b> System <\/b>/);
    assert.doesNotMatch(text, /<b> Health <\/b>/);
});

test('pages replace the home grid, keep context and legend fixed and scroll their body', () => {
    const page = pageForTile('system');
    const context = { snapshot: snapshot(), terminal: terminal(80, 24), frame: 0, owning: false };
    const built = pageBody(page, context);
    const rendered = renderPage(context.snapshot, context.terminal, { ...built, scroll: Number.MAX_SAFE_INTEGER, attention: 0 });
    assert.equal(rendered.lines.length, 24);
    const text = rendered.lines.map(stripAnsi);
    assert.match(text[0], /Promptbook · ptbk {3}birds · System/, 'pages keep the shared header with their title');
    assert.match(text[1], /^━+$/);
    assert.doesNotMatch(text.join('\n'), /╭─ System/, 'the root grid is not rendered around the page');
    assert.match(text[3], /↑ \d+ more/, 'a long page shows what is above');
    assert.match(text.at(-3), /activity line 79/, 'System keeps the operational log; its end shows the newest line');
    assert.match(text.at(-1), /Esc back/);
    const top = renderPage(context.snapshot, context.terminal, { ...built, anchor: undefined, scroll: 0, attention: 0 });
    assert.match(top.lines.map(stripAnsi)[4], /Lifecycle/);
    assert.match(top.lines.map(stripAnsi).at(-2), /↓ \d+ more/);

    const system = pageBody(pageForTile('system'), { ...context, snapshot: snapshot({ service: { ...snapshot().service, state: 'pause', pauseReasons: [{ id: 'manual', kind: 'manual', owner: 'System', summary: 'Paused', since: new Date().toISOString(), removable: true }, { id: 'health:x', kind: 'health', owner: 'Health', severity: 'soft', summary: 'Low free disk', since: new Date().toISOString(), incident: 'x', removable: true }] } }) }).body.map(stripAnsi).join('\n');
    assert.match(system, /2 active reasons/);
    assert.match(system, /Manual pause \(System\)/);
    assert.match(system, /Health soft — Low free disk/);
    assert.match(system, /ptbk 0\.119\.0-33/, 'technical metadata lives on System');
    // The engine update policy switch lives on System (progress is a system task in Tasks), not on App.
    const update = { policy: { isAutoUpdateEnabled: true, source: 'default' }, current: '0.119.0-33', installation: { scope: 'local', path: '/p/node_modules/ptbk' }, phase: 'idle', reason: 'ptbk 0.119.0-33 is the newest allowed release.', latest: '0.119.0-33', isSupported: true };
    const withUpdate = { ...context, snapshot: snapshot({ update }) };
    const systemPage = pageBody(pageForTile('system'), withUpdate);
    assert.match(systemPage.body.map(stripAnsi).join('\n'), /Engine updates[\s\S]*Automatic +on · updates\.isAutoUpdateEnabled \(default\)/);
    assert.match(systemPage.legend, /A turn automatic updates off · C check for a release now/);
    assert.doesNotMatch(systemPage.legend, /install now/);
    const pendingUpdate = { ...update, available: '0.119.0-34', target: '0.119.0-34', phase: 'waiting' };
    const pending = { ...context, snapshot: snapshot({ update: { ...pendingUpdate, canPrioritize: true } }) };
    assert.match(pageBody(pageForTile('system'), pending).legend, /^N install now/);
    assert.match(renderStatusRaw(pending.snapshot), /ptbk update --now to prioritize/);
    const prioritized = { ...context, snapshot: snapshot({ update: { ...pendingUpdate, prioritized: true } }) };
    const prioritizedPage = pageBody(pageForTile('system'), prioritized);
    assert.doesNotMatch(prioritizedPage.legend, /install now/);
    assert.doesNotMatch(prioritizedPage.body.map(stripAnsi).join('\n'), /ordinary work goes first/);
    const appPage = pageBody({ kind: 'app', scroll: 0 }, withUpdate);
    const appText = appPage.body.map(stripAnsi).join('\n');
    assert.doesNotMatch(`${appText}\n${appPage.legend}`, /Engine updates|automatic updates/);
    assert.match(appText, /Not linked/);
    assert.match(appText, /press L to paste it here/);
    assert.match(appText, /ABCD-EFGH-JKMN-PQRS-TVWX/, 'the fingerprint to compare with the App');
    assert.doesNotMatch(appText, /127\.0\.0\.1|Local dashboard|this computer only/, 'the local loopback address is not presented');
    const healthPage = pageBody(pageForTile('health'), context);
    assert.doesNotMatch(healthPage.legend, /\bP\b|Pause|Resume/, 'Health offers no generic manual Pause/Resume');
    assert.match(healthPage.legend, /K clean cache/);
});

test('list pages keep the selected item across live updates and re-sorting', () => {
    const tasks = (titles) => titles.map((title, index) => ({ ref: `tasks/${title}.book`, title, readiness: 'ready', reason: 'Ready', priority: index, doneCount: 0, source: `tasks/${title}.book` }));
    const page = { ...pageForTile('tasks'), sort: 'name' };
    const context = { snapshot: snapshot(), inventory: tasks(['b', 'c']) };
    keepSelection(page, context);
    page.focus = 1;
    page.selected = 'tasks/c.book';
    keepSelection(page, { ...context, inventory: tasks(['a', 'b', 'c']) });
    assert.equal(page.focus, 2, 'a task inserted above does not move the cursor to another task');
    page.descending = true;
    keepSelection(page, { ...context, inventory: tasks(['a', 'b', 'c']) });
    assert.equal(page.focus, 0, 'reversing keeps the same task selected');
    keepSelection(page, { ...context, inventory: tasks(['a', 'b']) });
    assert.equal(page.selected, 'tasks/b.book', 'a vanished item leaves the cursor at its position');
});

test('the Wallet tile and page show readiness, requests and labels with the common attention, never a secret', () => {
    const at = new Date().toISOString();
    const wallet = {
        state: 'ready',
        summary: '1 saved login · 1 login request waiting',
        facility: 'macos-keychain',
        records: [{ id: 'r1', origin: 'https://example.com', account: 'ja…@example.com', updatedAt: at, lastUsedAt: at, lastOutcome: 'signed-in' }],
        pending: [{ id: 'a1', origin: 'https://news.example', problem: 'missing', reason: 'A login for https://news.example is needed; the Wallet has none.', tasks: ['Weekly update'], browser: 'project-browser', createdAt: at, requests: 2 }],
    };
    const view = snapshot({ wallet });
    assert.ok(homeTiles(view).includes('wallet'), 'Wallet is a home tile');
    assert.equal(tileAttention(view, 'wallet')?.tone, 'warning', 'a pending login request uses the common attention');
    assert.equal(tileAttention(snapshot({ wallet: { ...wallet, pending: [] } }), 'wallet'), undefined, 'a ready Wallet without requests needs no attention');
    assert.equal(tileAttention(snapshot({ wallet: { ...wallet, pending: [], state: 'locked', problem: 'Enter the 12 words for recovery once.' } }), 'wallet')?.tone, 'warning', 'a locked Wallet asks for its restoration');
    const home = renderHome(view, terminal(120, 30), { focus: 'wallet', attention: new Map(), frame: 0, legend: ' Q leave' }).map(stripAnsi).join('\n');
    assert.match(home, /1 saved login · 1 login request/);
    assert.match(home, /login for news\.example/);
    const context = { snapshot: view, terminal: terminal(120, 30), frame: 0, owning: false };
    const page = pageBody(pageForTile('wallet'), context);
    const text = page.body.map(stripAnsi).join('\n');
    assert.match(text, /https:\/\/news\.example · no saved login · for Weekly update/);
    assert.match(text, /https:\/\/example\.com · ja…@example\.com/);
    assert.match(text, /never shown here/);
    assert.match(page.legend, /N add login/);
    assert.match(page.legend, /Enter add this login/, 'the focused request offers its protected input');
    assert.match(page.legend, /M mark as seen · X reject request/, 'seen and denial remain distinct');
    const empty = pageBody(pageForTile('wallet'), { ...context, snapshot: snapshot({ wallet: { state: 'empty', summary: 'Not set up (no saved logins)', records: [], pending: [] } }) });
    assert.match(empty.legend, /S set up \(shows 12 words for recovery once\)/);
    assert.doesNotMatch(`${text}\n${empty.body.join('\n')}`, /seed|mnemonic|BIP|passphrase/i, 'no technical jargon in the Wallet UI');
    // Each saved login shows its latest credential test (or live progress); the focused one offers Test.
    assert.match(text, /ja…@example\.com · used .* · unverified$/m, 'never tested: unverified');
    const tested = (record) => pageBody({ ...pageForTile('wallet'), focus: 1 }, { ...context, snapshot: snapshot({ wallet: { ...wallet, records: [{ ...wallet.records[0], ...record }] } }) });
    const rejected = tested({ verification: { state: 'rejected', at, reason: 'The website rejected this login; update it.' } });
    assert.match(rejected.body.map(stripAnsi).join('\n'), /· test rejected .*\n\s+The website rejected this login; update it\./);
    assert.match(rejected.legend, /Enter update · T test · D remove/);
    assert.match(tested({ verification: { state: 'verified', at, reason: 'The website accepted this login.' } }).body.map(stripAnsi).join('\n'), /· verified /);
    assert.match(tested({ verification: { state: 'incomplete', at, reason: 'No login form was found.' } }).body.map(stripAnsi).join('\n'), /unverified \(test incomplete .*\)\n\s+No login form was found\./);
    assert.match(tested({ testing: 'Signing in with this saved login' }).body.map(stripAnsi).join('\n'), /· testing: Signing in with this saved login…/);
    // A one-time code request asks for the code itself, not for a login.
    const code = pageBody(pageForTile('wallet'), { ...context, snapshot: snapshot({ wallet: { ...wallet, pending: [{ ...wallet.pending[0], problem: 'code', reason: 'https://news.example asks for a one-time code that only the owner can provide.' }] } }) });
    assert.match(code.body.map(stripAnsi).join('\n'), /https:\/\/news\.example · a one-time code is needed/);
    assert.match(code.legend, /Enter type the code/);
    assert.match(code.legend, /M mark as seen · X reject request/);
});

test('Wallet manual sign-in and Browser tab control: tab ownership and handoff shown apart from authentication, the save offer outside the stream', () => {
    const at = new Date().toISOString();
    const wallet = { state: 'ready', summary: '1 login request waiting', records: [], pending: [{ id: 'a1', origin: 'https://news.example', problem: 'missing', reason: 'A login is needed.', tasks: ['Weekly update'], browser: 'project-browser', createdAt: at, requests: 1 }] };
    const control = { id: 'tab-1', browser: 'project-browser', targetId: 'T1', purpose: 'wallet', request: 'a1', state: 'controlled', viewer: 'waiting', url: 'https://news.example/home', canGoBack: true, canGoForward: false, mode: 'headless', limitations: [], startedAt: at };
    const context = (tabControls, extra = {}) => ({ snapshot: snapshot({ wallet, ...(tabControls ? { tabControls } : {}) }), terminal: terminal(140, 40), frame: 0, owning: false, tabControl: true, ...extra });
    const text = (page) => page.body.map(stripAnsi).join('\n');

    // Before: the focused request offers Sign in manually (only where this client can present the viewer).
    assert.match(pageBody(pageForTile('wallet'), context()).legend, /B sign in manually/);
    assert.doesNotMatch(pageBody(pageForTile('wallet'), { ...context(), tabControl: false }).legend, /sign in manually/);

    // During: who has the tab and that it awaits the handoff; this terminal's link while the viewer waits.
    const viewers = new Map([['tab-1', { url: 'http://127.0.0.1:5555/#t=secret-token', state: 'waiting' }]]);
    const during = pageBody(pageForTile('wallet'), context([control], { viewers }));
    assert.match(text(during), /You control this tab · headless · Waiting for browser · awaiting your handoff · https:\/\/news\.example\/home/);
    assert.match(text(during), /Viewer: http:\/\/127\.0\.0\.1:5555\//);
    assert.match(during.legend, /H return control to agent · V reopen viewer · E end use/);
    assert.doesNotMatch(during.legend, /B sign in manually/);
    const paired = pageBody(pageForTile('wallet'), context([control], {
        viewers,
        snapshot: snapshot({ wallet, tabControls: [control], app: { hostname: 'project.engines.example' } }),
    }));
    assert.match(text(paired), /https:\/\/project\.engines\.example\/wallet#wallet-a1/);
    assert.match(paired.legend, /V reopen viewer/);
    assert.doesNotMatch(paired.legend, /B sign in manually/);

    // A detected sign-in does not hand the tab back; the save offer is a nonblocking Yes/No in the dashboard.
    const offered = pageBody(pageForTile('wallet'), context([{ ...control, viewer: 'connected', signIn: { detected: true, origin: 'https://news.example' }, offer: { id: 'o1', kind: 'update', origin: 'https://news.example', account: 'jane' } }]));
    assert.match(text(offered), /Sign-in to https:\/\/news\.example detected; the tab stays with you until you return it \(H\)/);
    assert.match(text(offered), /Update password in Wallet\? jane for https:\/\/news\.example · Y yes · N no/);
    assert.match(offered.legend, /Y save · N don’t save/);
    assert.doesNotMatch(offered.legend, /N add login/, 'N answers the offer while it is shown');
    assert.match(text(offered), /viewer open in another window/);

    // The Browser page lists tabs the user controls, and offers taking control of a tab.
    const tools = { revision: 1, items: [{ name: 'project-browser', type: 'BROWSER', variant: 'CHROME', variantLabel: 'Chrome', order: 1, isEnabled: true, summary: 'ready', state: 'ready', fields: {} }] };
    const browserPage = (controls) => pageBody({ kind: 'tool', name: 'project-browser', scroll: 0 }, { ...context(controls), snapshot: snapshot({ wallet, tools, ...(controls ? { tabControls: controls } : {}) }) });
    const page = browserPage([{ ...control, purpose: 'browse', request: undefined, task: 'Weekly update', title: 'News' }]);
    assert.match(text(page), /Tabs you control\n  Tab · taken from Weekly update · News\n\s+You control this tab/);
    assert.match(page.legend, /6 take control of a tab · H return control to agent · V reopen viewer · E end use/);
    assert.doesNotMatch(browserPage(undefined).legend, /H return control/, 'without a controlled tab only taking control is offered');
});

test('Usage tile and page: a seven-day summary with grouping-specific labels, visible billing mode and certainty, no price internals', () => {
    const totals = (change = {}) => ({ units: 3, input: 12000, output: 3400, cachedInput: 0, reasoning: 0, reportedCostUsd: 0, calculated: { apiUsd: 0.42, subscriptionEquivalentUsd: 1.5, priced: 2, estimated: 1, unpriced: 0 }, billing: { subscription: 2, api: 1, local: 0, unknown: 0 }, coverage: { reported: 2, unavailable: 1, costReported: 0 }, ...change });
    const usage = {
        days: 7,
        from: new Date(Date.now() - 7 * 86400000).toISOString(),
        to: new Date().toISOString(),
        computedAt: new Date().toISOString(),
        total: totals(),
        breakdowns: { agent: [{ label: 'Developer', filter: { agent: 'Developer' }, ...totals() }], agentInclusive: [{ label: 'Developer', ...totals({ input: 20000 }) }, { label: 'Lawyer', ...totals({ units: 1 }) }], harness: [{ label: 'openai-codex (codex)', ...totals() }], model: [{ label: 'gpt-test', ...totals() }], work: [{ label: 'task', ...totals() }] },
    };
    const view = terminal(120, 40);
    const tile = renderHome(snapshot({ usage }), view, { focus: 'usage', attention: new Map(), frame: 0, legend: '' }).map(stripAnsi).join('\n');
    assert.match(tile, /Usage/);
    assert.match(tile, /15k tokens · 3 runs · 7 days/);
    assert.match(tile, /M open/);
    const context = { snapshot: snapshot({ usage }), terminal: view, frame: 0, owning: false };
    const page = pageForTile('usage');
    const byAgent = pageBody(page, context).body.map(stripAnsi).join('\n');
    assert.match(byAgent, /^By executing agent$/m);
    // Rows are a selectable list (the focused one is marked); Enter narrows the view to it.
    assert.match(byAgent, /^[❯>] Developer +12k in · 3\.4k out/m);
    assert.match(pageBody(page, context).legend, /Enter only this · G group by harness/);
    assert.match(byAgent, /2 subscription · 1 API/, 'billing mode stays visible');
    assert.match(byAgent, /1 without reported usage/, 'missing usage is visible, not zero');
    assert.match(byAgent, /\$0\.42 API \(partly estimated\)/);
    assert.match(byAgent, /\$1\.50 token-price equivalent of subscription work/);
    assert.doesNotMatch(byAgent, /observedAt|effectiveFrom|price list version/i, 'technical price internals stay hidden');
    assert.doesNotMatch(byAgent, /openai-codex/, 'an agent view does not force a harness column');
    const inclusive = pageBody({ ...page, inclusive: true }, context).body.map(stripAnsi).join('\n');
    assert.match(inclusive, /including work it initiated \(rows overlap\)/);
    assert.match(inclusive, /^[❯> ] Lawyer/m);
    const byHarness = pageBody({ ...page, grouping: 'harness' }, context).body.map(stripAnsi).join('\n');
    assert.match(byHarness, /^[❯> ] openai-codex \(codex\)/m);
    assert.doesNotMatch(byHarness, /^[❯> ] Developer/m);
});

test('External activity log tile and page: saved external actions with explicit partial/uncertain outcomes and pending persistence', () => {
    // Today's time keeps the short clock form, so the tile layout does not depend on the date the suite runs.
    const at = new Date().toISOString();
    const record = (change) => ({ path: 'actions/2026-10-29-news/2026-10-29-1015-send-email-gmail.md', task: '2026-10-29-news', taskName: 'Weekly news', source: 'tasks/2026-10-29-news.book', operation: 'Send email', service: 'Gmail', target: 'reader@example.test', outcome: 'success', at, agent: '@Developer', impact: 2, ...change });
    const records = [record({ path: 'actions/2026-10-29-news/b.md', operation: 'Publish post', service: 'LinkedIn', outcome: 'uncertain', pending: true, impact: 3.5, attempts: 2 }), record({})];
    const actions = { total: 2, recent: records, pending: 1, unresolved: 0, revision: 7 };
    const view = terminal(120, 40);
    const tile = renderHome(snapshot({ actions }), view, { focus: 'actions', attention: new Map(), frame: 0, legend: '' }).map(stripAnsi).join('\n');
    assert.match(tile, /External activity log/);
    assert.match(tile, /2 external activities recorded/);
    assert.match(tile, /uncertain Publish post/, 'the outcome comes first and stays visible');
    assert.match(tile, /1 not committed yet/);
    const open = (query = {}, source = records) => pageBody({ ...pageForTile('actions'), ...query, view: buildActionView(source, query) }, { snapshot: snapshot({ actions }), terminal: view, frame: 0, owning: false });
    const page = open();
    const body = page.body.map(stripAnsi).join('\n');
    assert.equal(page.title, 'External activity log');
    assert.match(page.context, /View default \(batches collapsed\) · order smart \(impact and age\) · impact ≥ 1 · 2 actions, impact 3\.51 · 1 not committed/);
    assert.match(body, /impact 3\.5 Publish post · LinkedIn → reader@example\.test uncertain · 2 attempts · not committed · @Developer · Weekly news/);
    assert.match(body, /impact 2 Send email · Gmail → reader@example\.test success/);
    assert.match(page.legend, /G view · S order · A show all · F outcome/);
    assert.deepEqual(pageItemKeys({ ...pageForTile('actions'), view: buildActionView(records, {}) }, {}), [`action:${records[0].path}`, `action:${records[1].path}`]);

    // A batch is one row whose counts never claim all members succeeded; Enter shows all its separate records.
    const emails = Array.from({ length: 1000 }, (_, index) => record({ path: `actions/2026-10-29-news/${index}.md`, target: `reader${index}@example.test`, group: 'autumn', impact: 1, outcome: index < 3 ? 'failed' : 'success' }));
    const batch = open({}, emails);
    assert.equal(batch.body.length, 1);
    assert.match(stripAnsi(batch.body[0]), /latest .* impact 4 Batch autumn 1000 actions 3 failed, 997 success/);
    const members = open({ batch: 'autumn', limit: 5000 }, emails);
    assert.equal(members.title, 'External activity log › Batch autumn');
    assert.equal(members.body.length, 1000);
    assert.doesNotMatch(members.legend, /G view|show all/, 'the view and cutoff belong to the top level; opening a group shows every member');
    const bounded = open({ batch: 'autumn' }, emails);
    assert.match(stripAnsi(bounded.body.at(-1)), /… 800 more load as you move down/);

    // Unknown has a labelled position, and the cutoff says what it hides.
    const mixed = [record({ path: 'actions/a/1.md', impact: 0 }), record({ path: 'actions/a/2.md', impact: undefined }), record({ path: 'actions/a/3.md', impact: 4 })];
    const unknown = open({}, mixed);
    assert.deepEqual(unknown.body.map(stripAnsi).filter(Boolean).map((line) => /impact \S+|Unknown impact/.exec(line)[0]), ['impact 4', 'Unknown impact', 'impact unknown']);
    assert.match(unknown.context, /impact ≥ 1 \(1 below\)/);
    assert.match(open({ grouping: 'ungrouped' }, [record({ impact: 0 })]).body.map(stripAnsi).join(), /1 row is below impact 1; A shows all/);
    assert.match(stripAnsi(open({ outcome: 'failed' }, [record({ path: 'actions/a/1.md', group: 'g', impact: 1 }), record({ path: 'actions/a/2.md', group: 'g', impact: 1, outcome: 'failed' })]).body[0]), /1 of 2 actions 1 failed/);
    assert.match(open({ outcome: 'failed' }, [record({ impact: 2 })]).body.map(stripAnsi).join(), /No action has the outcome failed; X clears the filter/);
    assert.match(open({ outcome: 'failed' }, [record({ path: 'actions/a/1.md', outcome: 'failed' }), record({ path: 'actions/a/2.md' })]).context, /only failed · 1 of 2 actions, impact 2 filtered/);

    // Not loaded yet, or refused: the page says so.
    assert.match(pageBody(pageForTile('actions'), { snapshot: snapshot({ actions }), terminal: view, frame: 0, owning: false }).body.map(stripAnsi).join(), /Loading/);
    assert.match(pageBody({ ...pageForTile('actions'), problem: 'refused' }, { snapshot: snapshot({ actions }), terminal: view, frame: 0, owning: false }).body.map(stripAnsi).join(), /could not be read: refused/);
    const empty = open({}, []).body.map(stripAnsi).join('\n');
    assert.match(empty, /earlier tasks may have external work without a record/, 'empty prospective history is not a claim that nothing happened');
    // An opened record offers only its verified links: the task Book and evidence, and the receipt in its context.
    const opened = (links) => pageBody({ kind: 'action', scroll: 0, path: record({}).path, content: '# Send email', links }, { snapshot: snapshot({ actions }), terminal: view, frame: 0, owning: false });
    const linked = opened({ task: 'tasks/2026-10-29-news.book', evidence: 'traces/2026-10-29-news', receipt: 'https://mail.example.test/sent/42' });
    assert.match(linked.legend, /E open the task Book · T open the evidence/);
    assert.match(linked.context, /receipt https:\/\/mail\.example\.test\/sent\/42/);
    const unverified = opened({});
    assert.doesNotMatch(unverified.legend, /task Book|evidence|harness/, 'a task, evidence or session no longer known is not offered');
    assert.match(opened({ harness: 'codex/abc' }).legend, /H open the harness session/);
    assert.doesNotMatch(unverified.context, /receipt/);
});

test('project brief beneath the identity: the saved paragraph with its time, labelled clipping and honest absence', () => {
    const text = 'Publishing is on schedule. A temporary provider outage is awaiting its announced reset while other work continues. No action is needed from you.';
    const report = { path: 'report.book', state: 'available', brief: { text, at: new Date().toISOString() } };
    const wide = renderHome(snapshot({ report }), terminal(200, 50), view()).map(stripAnsi);
    assert.match(wide[2], /^ \S+ Publishing is on schedule\. A temporary provider outage/, 'the full-width brief comes right after the two-row identity');
    assert.doesNotMatch(wide.join('\n'), /CHAT MESSAGE|@Chatter/, 'parsed text, never raw Book syntax');
    const narrow = renderHome(snapshot({ report }), terminal(60, 18), view()).map(stripAnsi);
    const layout = homeLayout(homeTiles(snapshot()), 60, 18, 3);
    assert.match(narrow.slice(2, 2 + layout.brief).join(' '), /… J O full brief/, 'clipping is labelled with how to read it whole');
    const pending = renderHome(snapshot({ report: { ...report, generating: true } }), terminal(200, 50), view()).map(stripAnsi);
    assert.match(pending.slice(2, 5).join(' '), /updating…/, 'the previous brief stays readable while a new one is written');
});

test('rich Chatter brief renders Markdown and passive Book references in the CLI', () => {
    const content = [
        '**Publishing is on schedule**.',
        '- @Developer is working on {Next article}.',
        '| Chat | Note |',
        '| --- | --- |',
        '| {Planning call} | *No action* |',
    ].join('\n');
    const ansi = createStyle(true);
    const all = renderBriefMarkdown(content, ansi, true, 80);
    assert.deepEqual(all.map(stripAnsi), [
        'Publishing is on schedule.',
        '• @Developer is working on {Next article}.',
        'Chat            │ Note',
        '{Planning call} │ No action',
    ]);
    assert.ok(all[0].includes(ansi.bold('Publishing is on schedule')));
    assert.ok(all[1].includes(ansi.accent('@Developer')));
    assert.ok(all[1].includes(ansi.accent('{Next article}')));
    assert.ok(all[3].includes(ansi.italic('No action')));

    const report = { path: 'report.book', state: 'available', brief: { text: content, at: new Date().toISOString() } };
    const screen = renderHome(snapshot({ report }), terminal(80, 30, { style: ansi }), view());
    assert.match(stripAnsi(screen[2]), /Publishing is on schedule/);
    assert.match(stripAnsi(screen[3]), /• @Developer is working on \{Next article\}/);
    assert.match(stripAnsi(screen[4]), /J O full brief/);
    const pretty = renderStatusPretty(snapshot({ report }), terminal(80, 30)).join('\n');
    assert.match(pretty, /\{Planning call\} │ No action/);
    assert.ok(screen.every((row) => stringWidth(row) <= 80));

    const wrapped = renderBriefMarkdown('**abcdefghijklmnopqrstuvwxyz žluťoučký kůň**', ansi, false, 8);
    assert.ok(wrapped.every((row) => stringWidth(row) <= 8 && row.startsWith('\x1b[1m') && row.endsWith('\x1b[22m')));
    assert.equal(wrapped.map(stripAnsi).join('').replace(/\s/g, ''), 'abcdefghijklmnopqrstuvwxyzžluťoučkýkůň');

    const unsafe = renderBriefMarkdown('Daily update\x1b]52;c;c2VjcmV0\x07 ready.\x1b[2J', ansi, false, 80);
    assert.deepEqual(unsafe, ['Daily update ready.']);
});

test('Integration requests direct owners to the CLI while optional imports remain a passive hint', () => {
    const terminalView = terminal(120, 40);
    const waiting = snapshot({ integrationAttention: { count: 1, key: 'revision', imports: [] } });
    assert.equal(tileAttention(waiting, 'tools')?.key, 'integrations:revision');
    assert.match(tileLines(waiting, 'tools', terminalView, 0).join('\n'), /ptbk integration list/);
    assert.match(renderStatusRaw(waiting), /NEEDS YOUR ATTENTION \(1\)\n- 1 integration request/);
    assert.match(renderStatusPretty(waiting, terminalView).map(stripAnsi).join('\n'), /ptbk integration list/);
    const detected = snapshot({ integrationAttention: { count: 0, key: 'empty', imports: ['cursor'] } });
    assert.equal(tileAttention(detected, 'tools'), undefined);
    assert.match(tileLines(detected, 'tools', terminalView, 0).join('\n'), /Import available from cursor/);
});
