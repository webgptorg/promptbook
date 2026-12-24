import { normalizeAgentName } from '../book/references.js';
import { PtbkError } from '../common/errors.js';
import { sha256 } from '../common/fs.js';
import { Mutex } from '../common/mutex.js';
import type { AgentCatalog } from '../project/agents.js';
import type { ToolRecord } from '../tools/model.js';
import type { ToolOperation, ToolOperationOutcome, ToolOperationRequest } from '../tools/operations.js';
import {
    ManageProjectIntegrationsBody,
    type ProjectIntegrations,
    type ProjectIntegrationInput as Input,
    type ProjectIntegrationResult,
} from '../vendor/project-integrations.js';
import type { IntegrationCredentials } from '../wallet/integration-credentials.js';
import { asInput, asRecord } from './config.js';
import { detectedImports, previewImports } from './imports.js';
import { IntegrationProblem } from './mcp.js';
import { IntegrationRuntime, type TaskContext } from './runtime.js';
import { matches, preference, scanBooks, sourceAlias } from './selection.js';
import { fingerprint, IntegrationState, target } from './state.js';

type Owner = {
    root: string;
    env: NodeJS.ProcessEnv;
    wallet: IntegrationCredentials;
    records: () => readonly ToolRecord[];
    write: (request: ToolOperationRequest, expected?: ToolRecord) => Promise<ToolOperationOutcome>;
    changed: () => void;
};

/** Keep configuration in the existing tools collection, credentials in Wallet and host approvals outside Git. @private integrations */
export class ProjectIntegrationService {
    private readonly state: IntegrationState;
    private readonly runtime: IntegrationRuntime;
    private readonly mutex = new Mutex();
    private readonly imports = detectedImports();
    private books: Awaited<ReturnType<typeof scanBooks>> = [];
    private scanKey = '';

    public constructor(private readonly owner: Owner) {
        this.state = new IntegrationState(owner.root, owner.env);
        this.runtime = new IntegrationRuntime(owner.root, () => this.entries(), this.state, owner.wallet, owner.changed);
    }

    private entries(): Input[] {
        return this.owner.records().flatMap((record) => (record.type === 'MCP' || record.type === 'SKILL' ? [asInput(record)] : []));
    }

    /** Rebuild only on a Book change. Configuration is looked up live. */
    public async index(catalog: AgentCatalog): Promise<void> {
        const key = sha256(JSON.stringify(catalog.index.winners().map((book) => [book.relativePath, book.hash])));
        if (key !== this.scanKey) {
            this.books = await scanBooks(catalog);
            this.scanKey = key;
        }
    }

    public tools(context: TaskContext) {
        return this.runtime.tools(context);
    }
    public importSources(): ProjectIntegrations['imports'] {
        return this.state.dismissed ? [] : [...this.imports];
    }

    /** A configuration wait is evaluated against current settings, including manual edits to ptbk.json. */
    private ready(id: string, name: string): boolean {
        if (id.startsWith('setup:unlock:')) return !this.owner.wallet.hasLockedCredentials();
        const items = this.entries();
        const choices = id.startsWith('setup:direct:')
            ? items.filter((candidate) => candidate.url && name === sourceAlias(candidate.url, candidate.kind === 'skill', this.owner.root))
            : matches(items, name);
        return choices.length === 1 && choices[0].enabled && !this.runtime.needsApproval(choices[0]);
    }

    public action(id: string) {
        if (!id.startsWith('setup:') && !id.startsWith('script:')) return undefined;
        if (this.state.declined(id))
            return {
                state: 'dismissed' as const,
                origin: 'project integration',
                problem: 'missing' as const,
                integration: true as const,
                feedback: 'The owner declined this request. Continue without it or report the blocked step. Do not retry it.',
            };
        const entry = this.state.notices().find((notice) => notice.id === id);
        const waiting = entry && (id.startsWith('script:') || !this.ready(id, entry.name));
        if (entry && !waiting) this.state.clear(id);
        return {
            state: waiting ? ('pending' as const) : ('resolved' as const),
            origin: 'project integration',
            problem: 'missing' as const,
            integration: true as const,
            feedback:
                'Integration settings changed. Discover again and verify availability before continuing. Never repeat an external action already completed.',
        };
    }

    private inventory(bindings: Map<string, string>): Pick<ProjectIntegrations, 'items' | 'attention'> {
        const records = this.entries();
        const attention = new Map<string, ProjectIntegrations['attention'][number]>();
        const agents = new Map<string, Set<string>>();
        const add = (name: string, message: string, id = 'integration:' + sha256(name + message)) => {
            attention.set(id, { id, name: name.slice(0, 1024) || 'integration', message: message.slice(0, 16_384) });
        };
        for (const { declaration, agent } of this.books) {
            const selected = preference(records, declaration, this.owner.root);
            if (!selected) continue;
            const { name, item, problem } = selected;
            if (problem) add(name, problem);
            if (item && agent) {
                if (!agents.has(name)) agents.set(name, new Set());
                agents.get(name)!.add(agent.slice(0, 1024));
            }
            if (item && !item.enabled) add(name, 'A Book references a disabled integration.');
            if (selected.direct && item && this.runtime.needsApproval(item))
                add(name, 'Register and approve the source in project settings. ' + item.url);
            if (selected.direct && item && this.runtime.observed(item)?.error)
                add(name, 'A declared source could not be loaded. Check the Book and its integration settings.');
            if (selected.skill && item) {
                const seen = this.runtime.observed(item);
                if (seen && !seen.skills.some((skill) => normalizeAgentName(skill) === normalizeAgentName(selected.skill!)))
                    add(name, 'The referenced skill is unavailable on this MCP server.');
            }
        }
        for (const notice of this.state.notices()) {
            if (notice.id.startsWith('setup:') && this.ready(notice.id, notice.name)) continue;
            add(notice.name, notice.message, notice.id);
        }
        for (const request of this.owner.wallet.pending())
            add(request.name, 'Wallet access required (' + request.problem + '). Tasks: ' + JSON.stringify(request.tasks), request.id);
        const locked = this.owner.wallet.hasLockedCredentials();
        const items = records.map((item) => {
            const seen = this.runtime.observed(item);
            let status = !item.enabled
                ? 'disabled'
                : this.runtime.needsApproval(item)
                  ? 'needs-approval'
                  : seen?.challenge
                    ? 'needs-credential'
                    : seen?.error
                      ? 'error'
                      : seen
                        ? 'ready'
                        : 'unchecked';
            if (
                item.enabled &&
                status !== 'needs-approval' &&
                (item.credential || item.envKey || ((locked || bindings.has(item.name)) && (item.kind !== 'skill' || /^https?:/.test(item.url!))))
            ) {
                try {
                    if (bindings.get(item.credential ?? item.name) !== target(item)) status = 'needs-credential';
                } catch {
                    status = 'needs-credential';
                }
            }
            if (matches(records, item.name).length !== 1) add(item.name, 'Several names have the same Book identifier. Rename one of them.');
            if (status === 'needs-approval') add(item.name, 'Review and approve the exact source before use.');
            const alias = item.credential ?? item.name;
            if (status === 'needs-credential' && ![...attention.values()].some((entry) => entry.name === alias))
                add(item.name, 'Connect the matching project Wallet credential.');
            if (status === 'error') add(item.name, 'Integration unavailable. Check the source and test again.');
            return {
                ...item,
                approved: !this.runtime.needsApproval(item),
                status,
                tools: seen?.tools ?? [],
                skills: seen?.skills ?? [],
                agents: [...(agents.get(item.name) ?? [])],
            };
        });
        return { items, attention: [...attention.values()].slice(0, 4096) };
    }

    public attentionIds(): string[] {
        if (!this.books.length && !this.entries().length && !this.state.notices().length) return this.owner.wallet.pending().map((entry) => entry.id);
        return this.view().attention.map((entry) => entry.id);
    }

    public view(): ProjectIntegrations {
        const bindings = new Map<string, string>();
        let credentials: ProjectIntegrations['credentials'] = [];
        try {
            credentials = this.owner.wallet.list().map(({ name, target, kind, updatedAt }) => {
                bindings.set(name, target);
                return { name, kind, updatedAt };
            });
        } catch {
            /* An unreadable Wallet must not prevent inspection and repair of project tools. */
        }
        return { ...this.inventory(bindings), credentials, imports: this.importSources() };
    }

    private async write(operation: ToolOperation): Promise<ProjectIntegrationResult> {
        const expected = 'name' in operation ? this.owner.records().find((entry) => entry.name === operation.name) : undefined;
        const outcome = await this.owner.write({ operation, via: 'project-integrations' }, expected);
        if (outcome.status === 'needs-acknowledgement') throw new IntegrationProblem('This tool is currently in use.');
        return { message: outcome.summary };
    }

    /** Serialize owner changes. Never echo a parser/transport exception containing imported data or a callback. */
    public async manage(body: ManageProjectIntegrationsBody): Promise<ProjectIntegrationResult> {
        return await this.mutex.run(async () => {
            try {
                const result = await this.apply(ManageProjectIntegrationsBody.parse(body));
                this.owner.changed();
                return result;
            } catch (error) {
                if (error instanceof PtbkError) throw error;
                throw new PtbkError(
                    error instanceof IntegrationProblem
                        ? error.message
                        : 'Check the integration source, fields and access. No secret details are shown.',
                    { kind: 'usage' },
                );
            }
        });
    }

    private async apply(request: ManageProjectIntegrationsBody): Promise<ProjectIntegrationResult> {
        const wallet = this.owner.wallet;
        if (request.op === 'preview')
            return {
                message: 'Disabled suggestions only. Review all arguments and reconnect credentials in Wallet.',
                candidates: await previewImports(request),
            };
        if (request.op === 'dismiss') {
            this.state.dismiss();
            return { message: 'Import offer dismissed.' };
        }
        if (request.op === 'reject') {
            if (request.id.startsWith('ic_')) {
                if (!(await wallet.reject(request.id))) throw new PtbkError('No matching pending Wallet request.', { kind: 'not-found' });
            } else this.state.reject(request.id);
            return { message: 'Request declined.' };
        }
        if (request.op === 'approve-script') {
            this.state.approveScript(request.id);
            return { message: 'Approved one execution of this script with the displayed arguments.' };
        }
        if (request.op === 'oauth-finish') {
            const { name } = await wallet.finishOAuth(request.callbackUrl);
            for (const item of this.entries()) if ((item.credential ?? item.name) === name) this.runtime.reset(item);
            return { message: 'Access connected.' };
        }
        const items = this.entries();
        if (request.op === 'save') {
            const record = asRecord(request.item);
            const { name, variant, type, description: _description, ...integration } = record;
            const previous = items.find((item) => item.name === name);
            if (matches(items, name).some((item) => item.name !== name) || (previous && (previous.kind === 'skill') !== (type === 'SKILL'))) {
                throw new PtbkError('Choose a distinct integration name.', { kind: 'conflict' });
            }
            const result = await this.write(previous ? { kind: 'modify', name, changes: { variant, integration } } : { kind: 'add', tool: record });
            if (previous && fingerprint(previous) !== fingerprint(request.item)) this.state.forget(previous);
            if (previous) this.runtime.reset(previous);
            return result;
        }
        if (request.op === 'forget-credential') {
            await wallet.remove(request.name);
            for (const entry of items) if ((entry.credential ?? entry.name) === request.name) this.runtime.reset(entry);
            return { message: 'Wallet credential removed.' };
        }
        const item = items.find((entry) => entry.name === request.name);
        if (!item) throw new PtbkError('Integration not found.', { kind: 'not-found' });
        if ('item' in request && (fingerprint(request.item) !== fingerprint(item) || item.enabled !== request.item.enabled)) {
            throw new PtbkError('The configuration changed. Review it again.', { kind: 'conflict' });
        }
        const name = item.credential ?? item.name;
        switch (request.op) {
            case 'remove':
            case 'enable':
            case 'disable': {
                const result = await this.write({ kind: request.op, name: item.name });
                if (request.op === 'remove') this.state.forget(item);
                this.runtime.reset(item);
                return result;
            }
            case 'test':
                await this.runtime.test(item);
                return { message: 'Connection verified.' };
            case 'approve':
                this.state.approve(item);
                this.runtime.reset(item);
                return { message: 'This source is approved on this host.' };
            case 'credential':
                if (item.kind === 'stdio' && !item.envKey) throw new IntegrationProblem('Set the environment variable name first.');
                await wallet.save({ name, target: target(item), kind: request.kind, header: request.header, value: request.value });
                this.runtime.reset(item);
                return { message: 'Wallet credential saved.' };
            case 'oauth': {
                if (item.kind === 'stdio') throw new IntegrationProblem('Use an environment variable for local MCP access.');
                const flow = await wallet.beginOAuth({ name, target: target(item), clientId: request.clientId });
                return { message: 'Complete authorization in your browser.', authorizationUrl: flow.url };
            }
        }
    }
}
