import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { runDashboard } from '../../dist/ui/dashboard.js';
import { createTerminalProfile } from '../../dist/ui/terminal.js';

const tool = (name, order) => ({
    name, order, type: 'HARNESS', variant: 'OPENAI_CODEX', variantLabel: 'OpenAI Codex', isEnabled: true,
    state: 'usable', summary: 'Test fixture tool', fields: {},
});

export const snapshot = {
    revision: 1,
    observedAt: '2026-12-01T10:00:00Z',
    project: { name: 'pointer fixture', path: process.cwd() },
    engine: { version: '0.119.0-166', installation: process.cwd(), scope: 'global' },
    service: { mode: 'daemon', state: 'running', pid: 123, instanceId: 'fixture', commitMode: 'commit', lifecycle: { settling: false } },
    phase: 'idle',
    tools: { items: [tool('first-fixture-tool', 1), tool('second-fixture-tool', 2)], problems: [] },
    chats: { total: 0, unread: 0, recent: [], waiting: [] },
    queue: [], queueTotal: 0, results: { completed: 0, failed: 0, recent: [] },
    blockers: [], errors: [], activity: [], agents: [], harnesses: [], settings: [],
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const receipt = process.argv[2];
    const operations = [];
    const outcome = await runDashboard(createTerminalProfile(), {
        snapshot: async () => snapshot,
        watch: async (_, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(snapshot), { once: true })),
        action: async (name) => { throw new Error(`Unexpected fixture action ${name}`); },
        chats: {},
        tool: async ({ operation }) => {
            operations.push(operation);
            await writeFile(receipt, JSON.stringify(operations), 'utf8');
            return { status: 'applied', summary: 'Fixture operation applied' };
        },
        inventory: async () => [],
        inspect: async (method, { name, refresh }) => {
            if (method !== 'harness-usage' || !snapshot.tools.items.some((item) => item.name === name)) {
                throw new Error(`Unexpected fixture inspection ${method} ${name}`);
            }
            return {
                status: 'fresh', observedAt: snapshot.observedAt, plan: null, settingsUrl: null, sharedWith: [],
                meters: [{ id: 'fixture', label: 'Fixture quota', kind: 'quota', scope: null, usedPercent: refresh ? 42 : 25,
                    used: null, total: null, remaining: null, unit: null, windowDurationMinutes: 300, resetsAt: null, unlimited: false }],
            };
        },
        owning: false,
    });
    process.exit(outcome === 'left' ? 0 : 1);
}
