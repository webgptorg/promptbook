#!/usr/bin/env node
/*
 * Deterministic substitute of the OpenAI Codex CLI for ptbk fixtures (no account, no inference).
 *
 * It answers metadata probes like the real CLI and, for `codex exec --json`, emits the real JSONL event format.
 * Behavior is driven by markers in the task text:
 *   ASK_USER        → asks the user in a chat through the ptbk MCP bridge, then waits for the answer
 *   FAIL_CHECK_ONCE → first attempt writes a file that fails the fixture check
 *   BLOCKED         → reports blocked
 *   NEEDS_FIXER     → reports blocked unless the acting agent is Fixer (which then completes the work)
 *   NO_REPORT       → omits the completion line
 *   CREATE_FOLLOW_UP → also writes two follow-up task Books; on the first attempt the second copies this task's
 *                      name (Promptbook must reject it), on a repair attempt it gets its own dated name
 *   SLOW_WORK       → waits for $FAKE_CODEX_WORK_BARRIER to be removed, when set, then works for
 *                     $FAKE_CODEX_SLOW_MS (default 6 s) before finishing (lifecycle draining)
 *   QUOTA_NATIVE    → a native (ChatGPT) run fails with a usage limit; an API-key run (CODEX_API_KEY) succeeds
 *   QUOTA_RESET     → a native run fails with a usage limit that states its reset ("try again in 2 days 3 hours")
 *   TECHNICAL_NATIVE → a native run fails technically (a dropped stream, neither quota nor authentication); an API-key
 *                     run succeeds
 *   LIST_BROWSERS   → after the work (and any SLOW_WORK wait) lists the browser tools through the bridge into
 *                     output/browsers.txt (a tool added meanwhile must be visible to this same task)
 *   CLAIM_SHARED    → claims output/shared.txt through the `claim_files` tool, appends the task name to it, holds
 *                     it while $FAKE_CODEX_SHARED_BARRIER exists (at most $FAKE_CODEX_SHARED_BARRIER_MS, default
 *                     90 s) and then keeps working for $FAKE_CODEX_SLOW_MS (concurrent same-file work waits for the claim)
 *   WALLET_LOGIN    → opens $FAKE_LOGIN_URL in the project browser and calls `wallet_login`: a waiting Wallet request
 *                     ends the turn waiting-for-user, a sign-in writes the page heading to output/wallet.txt
 *   NEEDS_PREREQUISITE (in the task's name) → sends a successful email (external action), writes partial work to
 *                     output/ledger.txt, creates the prerequisite "XML parser for the ledger" through
 *                     `create_prerequisite_task` and reports waiting-for-task; resumed after it, it completes the work
 *                     and notes whether the email is already recorded (it never sends it again)
 *   EXTERNAL_BATCH → records one failed and two successful emails of one bulk operation, and writes one output file.
 *   EXTERNAL_ACTIONS → attempt 1 records a successful email, an uncertain (lost acknowledgement) post and an intent
 *                     without an outcome through the action tools, then writes BROKEN output (the check fails); a
 *                     repair attempt reconciles the post from the prompt's action records by its id, without resending
 * Project brief turns (`# Project brief`) reply with one fixture paragraph counting the digest's completed results; the
 * first $FAKE_CODEX_FAIL_BRIEFS of them (per $FAKE_CODEX_LOG) fail like a provider outage instead.
 * Router turns (`## Assignment work`, tasks and chat routing) choose the first listed agent's example combination
 * (ROUTE_IMPOSSIBLE in the target reports no compatible combination). Chat turns (`# Conversation`) reply read-only; a user message containing CREATE_TASK makes the agent create a task
 * through the `create_task` tool (with system purpose when it also contains SUPPORTING_WORK), one containing CONSULT_TEAM consults @Developer through the `consult` tool and one
 * containing CORRECTION adds a `PTBK_LEARN` note and one containing SLOW_REPLY reports a command and a reasoning summary,
 * then works for $FAKE_CODEX_SLOW_MS before its reply. The first turn answering FAIL_REPLY_ONCE (per $FAKE_CODEX_LOG)
 * reports a reasoning summary and then fails like a provider outage. Consultation turns (`# Consultation`) answer
 * read-only.
 * Every executed turn is appended to $FAKE_CODEX_LOG (one JSON line) when set; initialization's preparatory check and
 * naming calls are not turns (see main).
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';

const args = process.argv.slice(2);
const print = (value) => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);

if (args[0] === '--version') {
    print('codex-cli 9.9.9');
    process.exit(0);
}
// Native sign-in: with $FAKE_CODEX_AUTH_FILE, the login state is that file's existence; a separate $CODEX_HOME (a
// native account context) keeps its own file of that name, signed in independently. `login --device-auth` follows
// $FAKE_CODEX_LOGIN_RESULT (success, expired, disabled or denied) and records its BROWSER/API-key environment and
// account home in $FAKE_CODEX_LOGIN_LOG; $FAKE_CODEX_NO_DEVICE_AUTH hides the flag like an older Codex.
const authFile = process.env.FAKE_CODEX_AUTH_FILE && process.env.CODEX_HOME ? join(process.env.CODEX_HOME, basename(process.env.FAKE_CODEX_AUTH_FILE)) : process.env.FAKE_CODEX_AUTH_FILE;
if (args[0] === 'login' && args.includes('--help')) {
    print(`Manage login\n\nUsage: codex login [OPTIONS] [COMMAND]\n\nOptions:\n      --with-api-key\n${process.env.FAKE_CODEX_NO_DEVICE_AUTH ? '' : '      --device-auth\n'}  -h, --help`);
    process.exit(0);
}
if (args[0] === 'login' && args[1] !== 'status') {
    if (process.env.FAKE_CODEX_LOGIN_LOG) appendFileSync(process.env.FAKE_CODEX_LOGIN_LOG, `${JSON.stringify({ args, browser: process.env.BROWSER ?? null, apiKey: Boolean(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY), home: process.env.CODEX_HOME ?? null })}\n`);
    print('Follow these steps to sign in with ChatGPT using device code authorization:\n\n1. Open this link in your browser and sign in to your account\n   https://auth.example.test/codex/device\n\n2. Enter this one-time code (expires in 15 minutes)\n   FAKE-C0DE');
    const result = process.env.FAKE_CODEX_LOGIN_RESULT ?? 'success';
    if (result === 'success') {
        if (authFile) {
            if (process.env.CODEX_HOME) mkdirSync(process.env.CODEX_HOME, { recursive: true });
            writeFileSync(authFile, 'signed in\n');
        }
        print('Successfully logged in');
        process.exit(0);
    }
    process.stderr.write(`Error logging in with device code: ${{ expired: 'device auth timed out after 15 minutes', disabled: 'device code login is not enabled for this Codex server. Use the browser login or verify the server URL.', denied: 'device authorization was denied' }[result] ?? result}\n`);
    process.exit(1);
}
if (args[0] === 'login' && args[1] === 'status') {
    if (process.env.FAKE_CODEX_STATUS_ERROR) {
        process.stderr.write(`${process.env.FAKE_CODEX_STATUS_ERROR}\n`);
        process.exit(1);
    }
    if (process.env.FAKE_CODEX_SIGNED_OUT || (authFile && !existsSync(authFile))) {
        process.stderr.write('Not logged in\n');
        process.exit(1);
    }
    process.stderr.write('Logged in using ChatGPT\n');
    process.exit(0);
}
// Session lifecycle: `exec resume <id> -` continues a provider session and `resume <id>` is the actual client; it logs
// to $FAKE_CODEX_NATIVE_LOG and waits for a line of input before leaving ($FAKE_CODEX_NO_RESUME hides both).
if (args[0] === 'exec' && args[1] === 'resume' && args.includes('--help')) {
    print(process.env.FAKE_CODEX_NO_RESUME ? 'Usage: codex exec resume' : 'Usage: codex exec resume [OPTIONS] [SESSION_ID] [PROMPT]');
    process.exit(0);
}
if (args[0] === 'resume' && args.includes('--help')) {
    print(process.env.FAKE_CODEX_NO_RESUME ? 'Usage: codex resume' : 'Usage: codex resume [OPTIONS] [SESSION_ID] [PROMPT]');
    process.exit(0);
}
if (args[0] === 'resume') {
    if (process.env.FAKE_CODEX_NATIVE_LOG) appendFileSync(process.env.FAKE_CODEX_NATIVE_LOG, `${JSON.stringify({ args, home: process.env.CODEX_HOME ?? null, tty: Boolean(process.stdin.isTTY) })}\n`);
    process.stdout.write(`FAKE_NATIVE_CLIENT ${args[1]}\n`);
    process.stdin.once('data', () => process.exit(Number(process.env.FAKE_CODEX_NATIVE_EXIT ?? 0)));
    process.stdin.resume();
} else if (args[0] === 'exec' && args.includes('--help')) {
    print('Usage: codex exec [OPTIONS] [PROMPT]\n  --json\n  --sandbox <MODE>\n  --add-dir <DIR>\n  --skip-git-repo-check');
    process.exit(0);
}
if (args[0] === 'resume') {
    // The client above stays alive until its input.
} else if (args[0] === 'app-server') {
    process.stdin.setEncoding('utf8');
    let buffer = '';
    process.stdin.on('data', (chunk) => {
        buffer += chunk;
        for (;;) {
            const index = buffer.indexOf('\n');
            if (index < 0) break;
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            const message = JSON.parse(line);
            if (message.method === 'initialize') print({ id: message.id, result: { userAgent: `${message.params?.clientInfo?.name ?? 'client'}/0.166.0 (fake)` } });
            else if (message.method === 'model/list') print({ id: message.id, result: { data: process.env.FAKE_CODEX_MODELS ? JSON.parse(process.env.FAKE_CODEX_MODELS) : [{ model: 'fake-model-1' }, { model: 'fake-model-2' }] } });
            else if (message.method) realtime(message);
        }
    });
    process.stdin.on('end', () => process.exit(0));
} else if (args[0] === 'exec') {
    main().catch((error) => {
        process.stderr.write(`${error.stack ?? error}\n`);
        process.exit(1);
    });
} else {
    process.stderr.write(`fake codex: unsupported arguments ${args.join(' ')}\n`);
    process.exit(2);
}

/** Parses `-c key=value` overrides (TOML values). */
function configOverrides() {
    const result = {};
    for (let index = 0; index < args.length; index++) {
        if (args[index] !== '-c') continue;
        const [key, ...rest] = args[index + 1].split('=');
        result[key] = rest.join('=');
    }
    return result;
}

/** Minimal TOML value parser for strings, arrays of strings and inline tables of strings. */
function tomlValue(text) {
    const trimmed = text.trim();
    if (trimmed.startsWith('[')) return JSON.parse(trimmed);
    if (trimmed.startsWith('{')) {
        const body = trimmed.slice(1, -1).trim();
        const result = {};
        for (const match of body.matchAll(/([A-Za-z0-9_]+)\s*=\s*("(?:[^"\\]|\\.)*")/g)) result[match[1]] = JSON.parse(match[2]);
        return result;
    }
    if (trimmed.startsWith('"')) return JSON.parse(trimmed);
    return trimmed;
}

/** Calls a tool of the ptbk MCP server configured for this turn (`listOnly`: loads the server and lists its tools, as the CLI does at startup). */
async function callTool(name, toolArguments, { listOnly = false } = {}) {
    const overrides = configOverrides();
    const command = tomlValue(overrides['mcp_servers.ptbk.command']);
    const commandArgs = tomlValue(overrides['mcp_servers.ptbk.args']);
    const env = tomlValue(overrides['mcp_servers.ptbk.env']);
    const child = spawn(command, commandArgs, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buffer = '';
    const pending = new Map();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        for (;;) {
            const index = buffer.indexOf('\n');
            if (index < 0) break;
            const message = JSON.parse(buffer.slice(0, index));
            buffer = buffer.slice(index + 1);
            pending.get(message.id)?.(message);
        }
    });
    const request = (id, method, params) =>
        new Promise((resolve) => {
            pending.set(id, resolve);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });
    await request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-codex', version: '1' } });
    const list = await request(2, 'tools/list', {});
    const names = list.result.tools.map((tool) => tool.name);
    if (listOnly) {
        child.stdin.end();
        return names.join(', ');
    }
    if (!names.includes(name)) throw new Error(`Tool ${name} missing (have ${names.join(', ')})`);
    const response = await request(3, 'tools/call', { name, arguments: toolArguments });
    child.stdin.end();
    return response.result.content[0].text;
}

async function main() {
    const prompt = readFileSync(0, 'utf8');
    // $FAKE_CODEX_IGNORE_TERM_FILE: a turn of SLOW_WORK that cannot be interrupted; it notes in that file having run to its end.
    if (process.env.FAKE_CODEX_IGNORE_TERM_FILE && prompt.includes('SLOW_WORK')) {
        process.on('SIGTERM', () => undefined);
        process.on('exit', () => appendFileSync(process.env.FAKE_CODEX_IGNORE_TERM_FILE, 'settled\n'));
    }
    // Preparatory calls of initialization (not project turns, never logged): the real functional check answers PONG
    // ($FAKE_CODEX_CHECK_FAIL fails it like a broken sandbox) and project naming answers a fixture name derived from the
    // brief's meaning marker NAME_ME:<title> ($FAKE_CODEX_NAME_FAIL fails it).
    if (prompt.startsWith('# Harness check') || prompt.startsWith('# Project name')) {
        const check = prompt.startsWith('# Harness check');
        if (process.env.FAKE_CODEX_PREPARATION_LOG) appendFileSync(process.env.FAKE_CODEX_PREPARATION_LOG, `${JSON.stringify({ kind: check ? 'check' : 'name', cwd: process.cwd(), home: process.env.CODEX_HOME ?? null, args, config: configOverrides(), apiKey: Boolean(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) })}\n`);
        print({ type: 'thread.started', thread_id: `fake-${Date.now()}` });
        print({ type: 'turn.started' });
        const model = args[args.indexOf('--model') + 1];
        if ((JSON.parse(process.env.FAKE_CODEX_REJECT_MODELS ?? '[]')).includes(model) || process.env.FAKE_CODEX_CHECK_ERROR) {
            print({ type: 'turn.failed', error: { message: process.env.FAKE_CODEX_CHECK_ERROR ?? JSON.stringify({ error: { code: 'model_not_found', message: `The '${model}' model is not supported when using Codex with a ChatGPT account.` } }) } });
            process.exit(1);
        }
        if (check ? process.env.FAKE_CODEX_CHECK_FAIL : process.env.FAKE_CODEX_NAME_FAIL) {
            print({ type: 'turn.failed', error: { message: check ? 'sandbox: landlock is not supported by this kernel' : 'unexpected provider error' } });
            process.exit(1);
        }
        const title = /NAME_ME:([^\n]+)/.exec(prompt)?.[1]?.trim() ?? 'Fixture Project';
        // Local capability checks: a scratch file (not written under the read-only sandbox, nor by a model without tool
        // calls when $FAKE_CODEX_NO_TOOLS is set) and a continued session.
        const readOnly = args.includes('read-only') || configOverrides().sandbox_mode === '"read-only"';
        if (prompt.includes('ptbk-check.txt') && !readOnly && !process.env.FAKE_CODEX_NO_TOOLS) writeFileSync(join(process.cwd(), 'ptbk-check.txt'), 'READY\n');
        const resumed = args[1] === 'resume';
        // The tool-bridge check: a model with tool calls ($FAKE_CODEX_NO_TOOLS/$FAKE_CODEX_NO_MCP: without) calls the check tool.
        if (prompt.includes('ptbk_capability_check')) {
            const unable = process.env.FAKE_CODEX_NO_TOOLS || process.env.FAKE_CODEX_NO_MCP;
            const code = unable ? (await callTool(undefined, {}, { listOnly: true }), 'I cannot call tools.') : await callTool('ptbk_capability_check', {});
            print({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: code } });
            print({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 2 } });
            process.exit(0);
        }
        const text = prompt.includes('ptbk-check.txt') ? 'DONE' : prompt.includes('Remember the code word') ? 'OK' : prompt.includes('What was the code word') ? (resumed ? 'ORCHID-42' : 'I do not know.') : check ? 'PONG' : JSON.stringify({ title, folder: title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), language: process.env.FAKE_CODEX_PROJECT_LANGUAGE });
        print({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } });
        print({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 2 } });
        process.exit(0);
    }
    // The session looking for a Wallet test's one-time code reads the fixture's inbox ($FAKE_INBOX_URL) through the project browser.
    if (prompt.startsWith('# One-time login code')) {
        print({ type: 'thread.started', thread_id: `fake-${Date.now()}` });
        print({ type: 'turn.started' });
        const inbox = process.env.FAKE_INBOX_URL ? await callTool('browser_open', { url: process.env.FAKE_INBOX_URL }) : '';
        const found = /your code is (\d+)/i.exec(inbox)?.[1];
        await callTool('report_login_code', found ? { code: found } : {});
        print({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'Reported.' } });
        print({ type: 'turn.completed', usage: { input_tokens: 30, cached_input_tokens: 0, output_tokens: 3 } });
        process.exit(0);
    }
    const reference = /- Reference: (\{[^{}]+\}|\S+)/.exec(prompt)?.[1]?.trim() ?? 'unknown';
    const stamp = /TASK <readable title> — ([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]{8})/.exec(prompt)?.[1] ?? '2026-01-01 00:00:00';
    const title = /- Name: (.+)/.exec(prompt)?.[1]?.trim() ?? 'unknown';
    const agent = /You are \*\*([^*]+)\*\*/.exec(prompt)?.[1] ?? 'unknown';
    const chat = prompt.startsWith('# Conversation');
    // `exec resume <id> -` continues that thread: the id is what stands before the final `-`.
    const resumedThread = args[1] === 'resume' ? args[args.length - 2] : undefined;
    const attempt = /## Feedback from attempt (\d+)/.exec(prompt) ? Number(/## Feedback from attempt (\d+)/.exec(prompt)[1]) + 1 : 1;
    // ptbk removes API keys from a native run's environment, so a present key means an explicit API_KEY instance.
    const api = Boolean(process.env.CODEX_API_KEY);
    const brief = prompt.startsWith('# Project brief');
    if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ reference, title, agent, attempt, resumedThread, changeMarkers: prompt.match(/CHANGE_MARKER_\w+/g) ?? [], attachmentMarkers: prompt.match(/ATTACHMENT_FIXTURE_[A-Z]+/g) ?? [], reassigned: prompt.includes('## Taking over a reassigned task'), assignment: prompt.includes('## Assignment work'), learning: prompt.includes('## Learning work'), discovery: prompt.includes('## Goal enquiry'), chat, brief, api, apiKey: api ? process.env.CODEX_API_KEY : undefined, config: configOverrides() })}\n`);
    print({ type: 'thread.started', thread_id: resumedThread ?? `fake-${Date.now()}` });
    print({ type: 'turn.started' });
    // Routing work only names the target: its markers apply to the target's own execution.
    // Quota markers apply to the task's own turns, not to other prompts that merely list its title (e.g. a brief).
    const taskTurn = !prompt.includes('## Assignment work') && !brief && !chat && !prompt.startsWith('# Consultation');
    if (prompt.includes('QUOTA_RESET') && !api && taskTurn) {
        print({ type: 'turn.failed', error: { message: "You've hit your usage limit. Upgrade to Pro, or try again in 2 days 3 hours." } });
        process.exit(1);
    }
    if (prompt.includes('TECHNICAL_NATIVE') && !api && taskTurn) {
        print({ type: 'turn.failed', error: { message: 'Fixture technical failure: the response stream disconnected before completion.' } });
        process.exit(1);
    }
    if (prompt.includes('QUOTA_NATIVE') && !api && taskTurn) {
        print({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } });
        process.exit(1);
    }
    const message = (text) => print({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } });
    const done = (summary, extra = {}) => message(`${summary}\n\nPTBK_RESULT ${JSON.stringify({ status: 'done', summary, evidence: 'fixture', ...extra })}`);
    if (prompt.startsWith('# Consultation')) {
        // $FAKE_CODEX_CONSULT_BARRIER: the advisor's turn notes `<barrier>.reached` and waits until the barrier is removed.
        if (process.env.FAKE_CODEX_CONSULT_BARRIER) {
            appendFileSync(`${process.env.FAKE_CODEX_CONSULT_BARRIER}.reached`, 'consultation\n');
            while (existsSync(process.env.FAKE_CODEX_CONSULT_BARRIER)) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        message('Fixture advice: keep it simple.');
    } else if (brief) {
        // $FAKE_CODEX_BRIEF_BARRIER: the brief notes `<barrier>.reached` and waits until the barrier is removed.
        if (process.env.FAKE_CODEX_BRIEF_BARRIER) {
            appendFileSync(`${process.env.FAKE_CODEX_BRIEF_BARRIER}.reached`, 'brief\n');
            while (existsSync(process.env.FAKE_CODEX_BRIEF_BARRIER)) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const outages = process.env.FAKE_CODEX_LOG ? `${process.env.FAKE_CODEX_LOG}.brief-outages` : undefined;
        const failed = outages && existsSync(outages) ? readFileSync(outages, 'utf8').split('\n').filter(Boolean).length : 0;
        if (outages && failed < Number(process.env.FAKE_CODEX_FAIL_BRIEFS ?? 0)) {
            appendFileSync(outages, 'outage\n');
            print({ type: 'turn.failed', error: { message: 'Fixture outage: the provider is unavailable.' } });
            process.exit(1);
        }
        // A brief is one paragraph from the engine's digest (the number of recent results proves it read the situation).
        const results = (prompt.match(/^- \S+ completed: /gm) ?? []).length;
        message(`Fixture brief number ${(prompt.match(/## Previous brief/) ? 2 : 1)}: ${results} recent result(s) are done and nothing needs your attention.`);
    } else if (chat) {
        const conversation = prompt.slice(prompt.indexOf('## Conversation so far'), prompt.indexOf('## How to answer'));
        const last = [...conversation.matchAll(/\*\*@User\*\* \([^)]*\):\n([^\n]*)/g)].pop()?.[1] ?? '';
        // One provider outage per fixture log: the first turn shows progress, then fails (the reply is owed).
        const outage = process.env.FAKE_CODEX_LOG ? `${process.env.FAKE_CODEX_LOG}.reply-outage` : undefined;
        if (last.includes('FAIL_REPLY_ONCE') && outage && !existsSync(outage)) {
            writeFileSync(outage, `${last}\n`);
            print({ type: 'item.completed', item: { id: 'item_reason', type: 'reasoning', text: 'Looking it up.' } });
            print({ type: 'turn.failed', error: { message: 'Fixture outage: the provider is unavailable.' } });
            process.exit(1);
        }
        let text = `Fixture reply to: ${last}`;
        // Directing existing work: CHANGE_TASK[name|operation|instruction|scope], TASK_STATUS[query], NOTIFY_TASK[name].
        const changing = /CHANGE_TASK\[([^|\]]*)\|([^|\]]*)\|([^|\]]*)(?:\|([^\]]*))?\]/.exec(last);
        if (changing) {
            print({ type: 'item.completed', item: { type: 'agent_message', text: `Change result: ${await callTool('change_task', { task: changing[1], operation: changing[2], instruction: changing[3], ...(changing[4] ? { scope: changing[4] } : {}) })}` } });
            print({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
            return;
        }
        const asking = /TASK_STATUS\[([^\]]*)\]/.exec(last);
        if (asking) {
            print({ type: 'item.completed', item: { type: 'agent_message', text: `Status result: ${await callTool('task_status', { query: asking[1] })}` } });
            print({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
            return;
        }
        const noting = /NOTIFY_TASK\[([^\]]*)\]/.exec(last);
        if (noting) {
            print({ type: 'item.completed', item: { type: 'agent_message', text: `Notify result: ${await callTool('notify_when_done', { task: noting[1] })}` } });
            print({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
            return;
        }
        if (last.includes('CREATE_TASK')) {
            const created = await callTool('create_task', { title: 'Task from chat', description: `Requested in a chat: ${last}`, agent: '@Developer', priority: 4, ...(last.includes('SUPPORTING_WORK') ? { purpose: 'operational' } : {}) });
            text += `\n${created}`;
        }
        if (last.includes('CONSULT_TEAM')) {
            const advice = await callTool('consult', { agent: '@Developer', question: `How should we approach: ${last}` });
            text += `\nDeveloper advises: ${advice}`;
        }
        if (last.includes('CORRECTION')) text += '\nPTBK_LEARN Prefer short answers in this project.';
        if (last.includes('SLOW_REPLY')) {
            // Progress the CLI exposes while it works: a command and a reasoning summary.
            print({ type: 'item.started', item: { id: 'item_cmd', type: 'command_execution', command: 'ls docs' } });
            print({ type: 'item.completed', item: { id: 'item_reason', type: 'reasoning', text: 'Checking the documentation first.' } });
            await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_CODEX_SLOW_MS ?? 6000)));
        }
        message(text);
    } else if (prompt.includes('## Assignment work')) {
        // Router: the first listed agent with an example combination (plugin defaults within its MODEL), or impossible.
        const choice = /^- (@\S+|\{[^}]+\})[^\n]*?for example `([^`]+)`/m.exec(prompt);
        if (!choice || prompt.includes('ROUTE_IMPOSSIBLE')) done('No compatible combination.', { routing: { impossible: 'fixture: no agent and combination fit' } });
        else {
            const fields = Object.fromEntries(choice[2].split(/\s+/).map((token) => token.split('=')));
            done(`${choice[1]} fits this task.`, { routing: { agent: choice[1], harness: fields.harness, model: fields.model, thinking: fields.thinking ?? null, runtime: fields.runtime }, priority: 3 });
        }
    } else if (prompt.includes('## Goal enquiry') && process.env.FAKE_CODEX_DISCOVERY_WORK === '1') {
        // A deterministic, authorized enquiry creates one ordinary task; a later enquiry finds it already recorded.
        const tasksDirectory = /top level of `([^`]+)\/`/.exec(prompt)?.[1] ?? 'tasks';
        const file = join(process.cwd(), tasksDirectory, 'goal-follow-up.book');
        if (!existsSync(file)) {
            writeFileSync(file, `TASK Discovered project review — ${stamp}\nGOAL Review the project and record findings.\nTASK AGENT @Developer\nMODEL harness=OPENAI_CODEX model=fake-model-1 thinking=medium runtime=official\n`);
            print({ type: 'item.completed', item: { id: 'item_discovery', type: 'file_change', changes: [{ path: file, kind: 'add' }] } });
            done('Recorded one useful project review task.');
        } else {
            done('Nothing to change.');
        }
    } else if (prompt.includes('## Learning work') || prompt.includes('## Goal enquiry')) {
        done('Nothing to change.');
    } else if (prompt.includes('NEEDS_FIXER') && agent !== 'Fixer') {
        message(`Cannot do it within my role.\nPTBK_RESULT ${JSON.stringify({ status: 'blocked', summary: 'blocked', reason: 'fixture problem outside my role' })}`);
    } else if (prompt.includes('BLOCKED')) {
        message(`Cannot do it.\nPTBK_RESULT ${JSON.stringify({ status: 'blocked', summary: 'blocked', reason: 'fixture blocker' })}`);
    } else if (prompt.includes('NO_REPORT') && attempt === 1) {
        message('I did something but forgot the report.');
    } else if (title.includes('NEEDS_PREREQUISITE')) {
        mkdirSync(join(process.cwd(), 'output'), { recursive: true });
        const file = join(process.cwd(), 'output', 'ledger.txt');
        if (!/prerequisite .* was completed/.test(prompt)) {
            const id = /intent (act-[a-z0-9]+)/.exec(await callTool('begin_external_action', { operation: 'Send email', service: 'Gmail', target: 'accountant@example.test', content: 'The ledger import has started.' }))?.[1];
            await callTool('record_external_action', { id, outcome: 'success', observed: 'Shown in the Sent folder.' });
            writeFileSync(file, 'partial: the ledger needs an XML parser\n');
            print({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'add' }] } });
            const created = await callTool('create_prerequisite_task', { title: 'XML parser for the ledger', goal: 'Parse the XML ledger export into rows.', agent: '@Developer' });
            message(`${created}\nPTBK_RESULT ${JSON.stringify({ status: 'waiting-for-task', summary: 'waiting for the XML parser' })}`);
        } else {
            const actions = prompt.includes('## External actions of this task') ? prompt.slice(prompt.indexOf('## External actions of this task')) : '';
            writeFileSync(file, `${readFileSync(file, 'utf8')}resumed; email already sent: ${/success: Send email/.test(actions)}\n`);
            print({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'update' }] } });
            done('Imported the ledger');
        }
    } else if (title.includes('DECISION_FIXTURE')) {
        if (prompt.includes('answered by') && prompt.includes('Wait for complete evidence')) {
            done('Human answer received; completed safely.');
        } else {
            const result = await callTool('request_decision', { title: 'Review missing evidence', summary: 'Which route should we use?', context: 'This is a non-production fixture; one document is absent.', options: [{ key: 'wait', label: 'Wait for complete evidence', detail: 'No outside action yet.' }, { key: 'submit', label: 'Submit incomplete', detail: 'An external effect.' }], impact: 4, impactReason: 'Potentially serious effect', topic: 'fixture-missing-proof' });
            if (!result.includes('pending human resolution')) throw new Error(result);
            const blocked = await callTool('begin_external_action', { operation: 'Submit incomplete', service: 'Fixture', target: 'fixture', content: 'No actual effect', impact: 4, impact_reason: 'Fixture' });
            if (!blocked.includes('blocked by decision')) throw new Error('Decision did not guard the external effect: ' + blocked);
            // Even a model that incorrectly says done must be checkpointed by the engine.
            done('Requested a choice and attempted to report done incorrectly.');
        }
    } else if (prompt.includes('ASK_USER') && !prompt.includes('## Conversation with the user')) {
        const text = await callTool('ask_user', { question: 'Which color should the fixture use?', choices: ['red', 'blue'], reason: 'The task does not say which color to use.', attempted: 'Checked the task and project instructions.' });
        message(`${text}\nPTBK_RESULT ${JSON.stringify({ status: 'waiting-for-user', summary: 'asked the user' })}`);
    } else if (prompt.includes('BROWSER_HANDOFF_FIXTURE')) {
        if (prompt.includes('Read the current page with browser_read') || prompt.includes('Recheck the page if it is still available')) {
            const page = await callTool('browser_read', {});
            if (!page.includes('from-user')) throw new Error('The task did not get back the actual human-edited draft.');
            done('Verified the same draft without submitting');
        } else {
            const page = await callTool('browser_open', { url: process.env.FAKE_HANDOFF_URL });
            if (!page.includes('from-agent')) throw new Error('The first turn did not open the fixture draft.');
            const offered = await callTool('browser_offer_handoff', { reason: 'Leave the draft open for review without submitting', waitForReturn: true });
            if (!offered.includes('offered in the chat/task')) throw new Error('The real task could not offer its browser tab: ' + offered);
            message(offered + '\nPTBK_RESULT ' + JSON.stringify({ status: 'waiting-for-user', summary: 'Waiting for browser review' }));
        }
    } else if (prompt.includes('WALLET_LOGIN')) {
        await callTool('browser_open', { url: process.env.FAKE_LOGIN_URL });
        const probe = await callTool('wallet_login', { reason: 'The fixture site needs its account.' });
        const result = /No owner request was created/.test(probe)
            ? await callTool('wallet_login', { method: 'password', attemptOnly: false, reason: 'The fixture site needs its account.' })
            : probe;
        if (/protected Wallet request/.test(result)) {
            message(`${result}\nPTBK_RESULT ${JSON.stringify({ status: 'waiting-for-user', summary: 'waiting for a Wallet login' })}`);
        } else {
            mkdirSync(join(process.cwd(), 'output'), { recursive: true });
            const file = join(process.cwd(), 'output', 'wallet.txt');
            writeFileSync(file, `${result.split('\n')[0]}\n${/Welcome[^\n]*/.exec(result)?.[0] ?? 'no welcome'}\n`);
            print({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'update' }] } });
            done('Signed in through the Wallet');
        }
    } else if (prompt.includes('EXTERNAL_BATCH')) {
        mkdirSync(join(process.cwd(), 'output'), { recursive: true });
        const file = join(process.cwd(), 'output', 'external-batch.txt');
        for (const reader of ['one', 'two', 'three']) {
            await callTool('record_external_action', { operation: 'Send email', service: 'Gmail', target: `${reader}@example.test`, outcome: reader === 'two' ? 'failed' : 'success', observed: 'Reported by the mail provider.', impact: 1, impact_reason: 'One newsletter reader.', group: 'fixture-campaign' });
        }
        writeFileSync(file, 'campaign done\n');
        print({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'add' }] } });
        done('Performed the campaign');
    } else if (prompt.includes('EXTERNAL_ACTIONS')) {
        mkdirSync(join(process.cwd(), 'output'), { recursive: true });
        const file = join(process.cwd(), 'output', 'external-actions.txt');
        if (attempt === 1) {
            const idOf = (text) => /intent (act-[a-z0-9]+)/.exec(text)?.[1];
            const email = idOf(await callTool('begin_external_action', { operation: 'Send email', service: 'Gmail', account: 'fixture@example.test', target: 'reader@example.test', content: 'Weekly news.\nUnsubscribe: https://example.test/unsubscribe?token=SECRETTOKEN123456' }));
            await callTool('record_external_action', { id: email, outcome: 'success', observed: 'Shown in the Sent folder.', reference: '<msg-1@example.test>' });
            const post = idOf(await callTool('begin_external_action', { operation: 'Publish post', service: 'LinkedIn', target: 'company page', content: 'This week in AI.' }));
            await callTool('record_external_action', { id: post, outcome: 'uncertain', observed: 'The request timed out before an acknowledgement.' });
            await callTool('begin_external_action', { operation: 'Delete record', service: 'CRM', target: 'lead 42' });
            writeFileSync(file, 'BROKEN\n');
        } else {
            const section = prompt.slice(prompt.indexOf('## External actions of this task'));
            const post = /uncertain: Publish post[^\n]*id (act-[a-z0-9]+)/.exec(section)?.[1];
            await callTool('record_external_action', { id: post, outcome: 'success', observed: 'Reconciled: the post is visible on the company page.', reference: 'https://example.test/posts/1' });
            writeFileSync(file, `reconciled ${post}\n`);
        }
        print({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'update' }] } });
        done('Performed the external actions');
    } else if (prompt.includes('CLAIM_SHARED')) {
        const claimed = await callTool('claim_files', { paths: ['output/shared.txt'] });
        if (!/^Claimed/.test(claimed)) {
            message(`Could not claim: ${claimed}\nPTBK_RESULT ${JSON.stringify({ status: 'blocked', summary: 'blocked', reason: claimed })}`);
        } else {
            mkdirSync(join(process.cwd(), 'output'), { recursive: true });
            appendFileSync(join(process.cwd(), 'output', 'shared.txt'), `${title}\n`);
            // The fixture releases the first owner only after the service has observed the competing claim.
            if (process.env.FAKE_CODEX_SHARED_BARRIER) {
                const deadline = Date.now() + (Number(process.env.FAKE_CODEX_SHARED_BARRIER_MS) || 90_000);
                while (existsSync(process.env.FAKE_CODEX_SHARED_BARRIER)) {
                    if (Date.now() > deadline) throw new Error('The competing file claim did not reach its wait before the fixture barrier expired.');
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
            }
            await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_CODEX_SLOW_MS ?? 6000)));
            done('Appended to output/shared.txt');
        }
    } else {
        if (prompt.includes('SLOW_WORK')) {
            // Live tool changes must settle before this turn uses them, even on a slow native runner.
            if (process.env.FAKE_CODEX_WORK_BARRIER) {
                const deadline = Date.now() + 90_000;
                while (existsSync(process.env.FAKE_CODEX_WORK_BARRIER)) {
                    if (Date.now() > deadline) throw new Error('The live-tool fixture did not release the work barrier.');
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
            }
            // A concurrency fixture gates completion on actual peer acquisition instead of assuming a host can
            // launch every CLI within a short sleep. A serialized engine cannot pass this barrier.
            if (process.env.FAKE_CODEX_BARRIER_DIR) {
                const directory = process.env.FAKE_CODEX_BARRIER_DIR;
                mkdirSync(directory, { recursive: true });
                writeFileSync(join(directory, `${process.pid}.ready`), title);
                const deadline = Date.now() + 90_000;
                while (readdirSync(directory).filter((name) => name.endsWith('.ready')).length < Number(process.env.FAKE_CODEX_BARRIER_COUNT)) {
                    if (Date.now() > deadline) throw new Error('The independent tasks were not acquired together before the fixture barrier expired.');
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
            }
            await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_CODEX_SLOW_MS ?? 6000)));
        }
        const answer = [...prompt.slice(prompt.indexOf('## Conversation with the user')).matchAll(/^- @User: (.+)$/gm)].pop()?.[1];
        mkdirSync(join(process.cwd(), 'output'), { recursive: true });
        const file = join(process.cwd(), 'output', `${reference.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}.txt`);
        const content = prompt.includes('FAIL_CHECK_ONCE') && attempt === 1 ? 'BROKEN\n' : `${title}${answer ? ` (${answer})` : ''}\n`;
        writeFileSync(file, content);
        // Like the real CLI, every file this turn writes is reported as a file change.
        const written = [file];
        if (existsSync(join(process.cwd(), 'docs')) || prompt.includes('docs/promptbook-readiness.md')) {
            mkdirSync(join(process.cwd(), 'docs'), { recursive: true });
            writeFileSync(join(process.cwd(), 'docs', 'promptbook-readiness.md'), '# Readiness\n\nFixture project is ready.\n');
            written.push(join(process.cwd(), 'docs', 'promptbook-readiness.md'));
        }
        if (prompt.includes('CREATE_FOLLOW_UP')) {
            const tasksDirectory = /top level of `([^`]+)\/`/.exec(prompt)?.[1] ?? 'tasks';
            writeFileSync(join(process.cwd(), tasksDirectory, 'zz-follow-up-one.book'), `TASK Follow-up one — ${stamp}\nGOAL More work.\nTASK AGENT @Developer\n`);
            const second = attempt === 1 ? title : `Follow-up two — ${stamp}`;
            writeFileSync(join(process.cwd(), tasksDirectory, 'zz-follow-up-two.book'), `TASK ${second}\nGOAL Copied definition.\nTASK AGENT @Developer\n`);
            written.push(join(process.cwd(), tasksDirectory, 'zz-follow-up-one.book'), join(process.cwd(), tasksDirectory, 'zz-follow-up-two.book'));
        }
        if (prompt.includes('VERIFY_PROJECT_INTEGRATIONS')) {
            const sources = JSON.parse(await callTool('integration_search', {}));
            const skill = sources.find(entry => entry.kind === 'skill' && entry.preferred);
            const server = sources.find(entry => entry.kind === 'stdio' && entry.preferred);
            const guide = JSON.parse(await callTool('integration_call', { integration: skill.integration, action: 'skill' }));
            const response = await callTool('integration_call', { integration: server.integration, action: 'tool', name: 'read_total', args: {} });
            const evidence = join(process.cwd(), 'output', 'integration.json');
            writeFileSync(evidence, JSON.stringify([guide.instructions, response]));
            written.push(evidence);
        }
        if (prompt.includes('LIST_BROWSERS')) {
            writeFileSync(join(process.cwd(), 'output', 'browsers.txt'), `${await callTool('browser_list', {})}\n`);
            written.push(join(process.cwd(), 'output', 'browsers.txt'));
        }
        print({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: written.map((path) => ({ path, kind: 'update' })) } });
        // Cancellation fixtures can stop a real turn after it has produced and reported partial work.
        if (prompt.includes('SLOW_WORK') && process.env.FAKE_CODEX_OUTPUT_BARRIER) {
            const deadline = Date.now() + 90_000;
            while (existsSync(process.env.FAKE_CODEX_OUTPUT_BARRIER)) {
                if (Date.now() > deadline) throw new Error('The partial-output fixture barrier was not released.');
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        }
        done(`Wrote ${file}`);
    }
    print({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
}


/**
 * Deterministic realtime voice of the fake app server, mirroring Codex with a ChatGPT login: the websocket transport
 * requires API-key auth and only realtime v3 WebRTC calls are accepted. $FAKE_CODEX_VOICE selects the release/account:
 * `ready` (default), `old` (no realtime interface), `api-key` (an API-key login) or `denied` (no realtime access). Every
 * request is appended to $FAKE_CODEX_VOICE_LOG with the app-server `-c` overrides. $FAKE_CODEX_VOICE_DELAY_MS (default
 * 800) after answering the offer, the provider "hears" one Czech question and answers it (transcripts and usage).
 */
function realtime(message) {
    const mode = process.env.FAKE_CODEX_VOICE ?? 'ready';
    const reply = (result) => message.id !== undefined && print({ id: message.id, result });
    const notify = (method, params) => print({ method, params });
    if (process.env.FAKE_CODEX_VOICE_LOG) appendFileSync(process.env.FAKE_CODEX_VOICE_LOG, `${JSON.stringify({ method: message.method, params: message.params, config: configOverrides() })}\n`);
    switch (message.method) {
        case 'thread/realtime/listVoices':
            if (mode === 'old') return print({ id: message.id, error: { code: -32601, message: 'Method not found' } });
            return reply({ voices: { v1: ['cove'], v2: ['marin'], defaultV1: 'cove', defaultV2: 'marin' } });
        case 'account/read':
            if (process.env.FAKE_CODEX_SIGNED_OUT) return reply({ account: null, requiresOpenaiAuth: true });
            return reply({ account: mode === 'api-key' ? { type: 'apiKey' } : { type: 'chatgpt', email: 'fixture@example.test', planType: 'plus' }, requiresOpenaiAuth: true });
        case 'thread/start':
            return reply({ thread: { id: 'thr-voice' }, model: 'fake-model-1', modelProvider: 'openai', serviceTier: null });
        case 'thread/realtime/start': {
            reply({});
            const params = message.params ?? {};
            if (params.transport?.type !== 'webrtc') return notify('thread/realtime/error', { threadId: 'thr-voice', message: 'realtime conversation requires API key auth' });
            if (params.version !== 'v3') return notify('thread/realtime/error', { threadId: 'thr-voice', message: 'AVAS realtime calls require realtime v1 or v3' });
            if (mode === 'denied') return notify('thread/realtime/error', { threadId: 'thr-voice', message: 'Realtime voice is not available for this plan.' });
            if (!String(params.transport.sdp).includes('m=audio')) return notify('thread/realtime/error', { threadId: 'thr-voice', message: 'Offer did not have an audio media section.' });
            notify('thread/realtime/started', { threadId: 'thr-voice', realtimeSessionId: 'rt-fake', version: 'v3' });
            notify('thread/realtime/sdp', { threadId: 'thr-voice', sdp: 'v=0\r\ns=fake-answer\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' });
            setTimeout(() => {
                notify('thread/realtime/transcript/delta', { threadId: 'thr-voice', role: 'user', delta: 'Ahoj, jaký' });
                notify('thread/realtime/transcript/done', { threadId: 'thr-voice', role: 'user', text: 'Ahoj, jaký je stav projektu?' });
                notify('thread/realtime/transcript/delta', { threadId: 'thr-voice', role: 'assistant', delta: 'Všechno' });
                notify('thread/realtime/transcript/done', { threadId: 'thr-voice', role: 'assistant', text: 'Všechno běží podle plánu.' });
                notify('thread/tokenUsage/updated', { threadId: 'thr-voice', turnId: 't1', tokenUsage: { total: { totalTokens: 120, inputTokens: 100, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 }, last: {}, modelContextWindow: null } });
            }, Number(process.env.FAKE_CODEX_VOICE_DELAY_MS ?? 800));
            return;
        }
        case 'thread/realtime/appendText':
            return reply({});
        case 'thread/realtime/stop':
            reply({});
            return notify('thread/realtime/closed', { threadId: 'thr-voice', reason: 'stopped' });
        default:
            if (message.id !== undefined) print({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
    }
}
