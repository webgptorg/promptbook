import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promptbookAppData } from '../common/app-data.js';
import { sha256, writeFileAtomicSync } from '../common/fs.js';
import type { ProjectIntegrations, ProjectIntegrationInput as Input } from '../vendor/project-integrations.js';
import type { SkillScriptRequest } from './skills.js';
import { IntegrationProblem } from './mcp.js';

type Notice = ProjectIntegrations['attention'][number];
type State = { declined?: string[]; dismissed?: boolean; approvals: string[]; notices: Notice[]; scripts: string[] };

/** A credential is useful only at the remote endpoint or for this exact local command and environment binding. @private integrations */
export function target(item: Input): string {
    if (item.kind === 'stdio') return 'stdio:' + sha256(JSON.stringify([item.command, item.args ?? [], item.envKey]));
    if (!/^https?:\/\//i.test(item.url ?? '')) throw new IntegrationProblem('Only remote skills accept Wallet credentials.');
    return new URL(item.url!).href;
}

/** Never share an approval across aliases, destinations, transports or argument changes. @private integrations */
export function fingerprint(item: Input): string {
    return sha256(JSON.stringify([item.name, item.kind, item.url, item.command, item.args ?? [], item.credential, item.envKey]));
}

/** Per-project consent lives outside the repository. Copying a Book cannot authorize a process. @private integrations */
export class IntegrationState {
    private readonly file: string;
    private state: State = { approvals: [], notices: [], scripts: [] };

    public constructor(root: string, env: NodeJS.ProcessEnv) {
        this.file = join(promptbookAppData(env), 'integrations', sha256(root) + '.json');
        try {
            const saved = JSON.parse(readFileSync(this.file, 'utf8'));
            if (Array.isArray(saved.approvals) && Array.isArray(saved.notices) && Array.isArray(saved.scripts)) this.state = saved;
        } catch {
            /* Missing or unreadable local state never confers approval. */
        }
    }

    private store(change: Partial<State>): void {
        const updated = { ...this.state, ...change };
        writeFileAtomicSync(this.file, JSON.stringify(updated), { mode: 0o600 });
        this.state = updated;
    }

    public get dismissed(): boolean {
        return this.state.dismissed === true;
    }
    public dismiss(): void {
        this.store({ dismissed: true });
    }
    public approved(item: Input): boolean {
        return this.state.approvals.includes(fingerprint(item));
    }
    public approve(item: Input): void {
        if (!this.approved(item)) this.store({ approvals: [...this.state.approvals, fingerprint(item)] });
    }

    public forget(item: Input): void {
        const digest = fingerprint(item);
        this.store({
            approvals: this.state.approvals.filter((key) => key !== digest),
            notices: this.state.notices.filter((entry) => entry.name !== item.name),
            scripts: this.state.scripts.filter((id) => !id.startsWith('script:' + digest + ':')),
        });
    }

    public notices(): Notice[] {
        return this.state.notices.slice();
    }
    public declined(id: string): boolean {
        return this.state.declined?.includes(id) ?? false;
    }
    public reject(id: string): void {
        if ((!id.startsWith('setup:') && !id.startsWith('script:')) || !this.state.notices.some((entry) => entry.id === id))
            throw new IntegrationProblem('This request is no longer pending.');
        this.store({
            notices: this.state.notices.filter((entry) => entry.id !== id),
            declined: [...(this.state.declined ?? []), id].slice(-512),
        });
    }
    public notice(entry: Notice): void {
        if (this.declined(entry.id)) throw new IntegrationProblem('The owner already declined this request for this task. Do not retry it.');
        if (this.state.notices.some((item) => item.id === entry.id && item.message === entry.message)) return;
        if (this.state.notices.length >= 512) throw new IntegrationProblem('Review pending integration requests first.');
        this.store({ notices: [...this.state.notices.filter((item) => item.id !== entry.id), entry] });
    }
    public clear(id: string): void {
        if (this.state.notices.some((entry) => entry.id === id)) this.store({ notices: this.state.notices.filter((entry) => entry.id !== id) });
    }

    /** One consent covers one invocation of the exact reviewed bytes and argument vector, scoped to the task. */
    public script(item: Input, task: string, request: SkillScriptRequest): string | undefined {
        const id = 'script:' + fingerprint(item) + ':' + sha256(JSON.stringify([task, request.path, request.hash, request.args]));
        if (this.state.scripts.includes(id)) {
            this.store({ scripts: this.state.scripts.filter((key) => key !== id) });
            return undefined;
        }
        const message =
            'Run this code on the engine host? Review the complete script and arguments.\n' +
            JSON.stringify({ task, path: request.path, args: request.args, sha256: request.hash }) +
            '\n' +
            request.code;
        if (message.length > 16_384) throw new IntegrationProblem('This script exceeds the owner review limit.');
        this.notice({ id, name: item.name, message });
        return id;
    }

    public approveScript(id: string): void {
        if (!id.startsWith('script:') || !this.state.notices.some((entry) => entry.id === id))
            throw new IntegrationProblem('The script request is no longer pending.');
        this.store({ scripts: [...this.state.scripts, id], notices: this.state.notices.filter((entry) => entry.id !== id) });
    }
}
