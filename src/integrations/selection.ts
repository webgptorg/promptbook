import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { normalizeAgentName } from '../book/references.js';
import { sha256 } from '../common/fs.js';
import { resolveEffectiveAgent, type AgentCatalog } from '../project/agents.js';
import type { ProjectIntegrationInput as Input } from '../vendor/project-integrations.js';
import { asInput, asRecord } from './config.js';
import { integrationDeclarations, parseIntegrationDeclaration, type IntegrationDeclaration as Declaration } from './declarations.js';
import { skillEntryPoint } from './skills.js';

/** The Book comparison rule also applies across differently spelled configuration aliases. @private integrations */
export function matches(items: Input[], name: string): Input[] {
    const key = normalizeAgentName(name);
    return items.filter((item) => normalizeAgentName(item.name) === key);
}

/** Declarations are preferences. No model-supplied URL, command, credential or local path is accepted at call time. @private integrations */
export type Preference = { item?: Input; name: string; skill?: string; problem?: string; inline?: string; direct?: boolean; missing?: boolean };

/** Compare the file the loader would open without touching the filesystem or changing any request destination. */
function sourceKey(source: string, skill: boolean, root: string): string {
    if (!skill) return new URL(source).href;
    const file = skillEntryPoint(root, source);
    return process.platform === 'win32' && isAbsolute(file) ? file.toLowerCase() : file;
}

/** Canonical target shared by a literal Book source and a subsequently configured alias. @private integrations */
export function sourceAlias(source: string, skill: boolean, root: string): string {
    return (skill ? 'skill-' : 'mcp-') + sha256(sourceKey(source, skill, root)).slice(0, 16);
}

/** A configured endpoint wins even if disabled, so a literal URL cannot bypass its policy. @private integrations */
export function preference(items: Input[], entry: Declaration, root = process.cwd()): Preference | undefined {
    const skill = entry.keyword === 'SKILL';
    const name = (entry.server ?? entry.value).slice(0, 256);
    if (entry.kind === 'invalid') return { name: entry.keyword, problem: entry.problem };
    if (entry.kind === 'text' && !skill) return undefined;
    if (entry.kind === 'reference') {
        const choices = matches(items, name);
        if (choices.length !== 1)
            return {
                name,
                missing: !choices.length,
                problem: choices.length ? 'Ambiguous integration name.' : 'Add this integration in the project settings.',
            };
        const item = choices[0];
        if ((item.kind === 'skill') !== skill) return { name, problem: 'Integration type does not match the Book.' };
        return { name: item.name, item, ...(entry.server ? { skill: entry.value } : {}) };
    }
    let alias = (skill ? 'skill-' : 'mcp-') + sha256(entry.value).slice(0, 16);
    if (entry.kind === 'text') return { name: alias, item: { name: alias, kind: 'skill', enabled: true }, inline: entry.value, direct: true };
    if (entry.kind === 'path' && !skill) return { name: entry.keyword, problem: 'Register a local command as a named MCP server first.' };
    try {
        alias = sourceAlias(entry.value, skill, root);
        const literal = asInput(asRecord({ name: alias, enabled: true, kind: skill ? 'skill' : 'http', url: entry.value }));
        const key = sourceKey(entry.value, skill, root);
        const choices = items.filter((item) => (item.kind === 'skill') === skill && item.url && sourceKey(item.url, skill, root) === key);
        if (choices.length > 1 || (!choices.length && matches(items, alias).length))
            return { name: alias, problem: 'Use a named reference to select one integration.' };
        if (choices.length) return { name: choices[0].name, item: choices[0] };
        return { name: alias, item: literal, direct: true };
    } catch {
        return { name: alias, problem: 'Invalid source. Configure an address without embedded credentials.' };
    }
}

/** Private DNS answers are also rejected at socket creation, even when a public-looking name changes address. @private integrations */
export function requiresApproval(item: Input): boolean {
    if (item.kind === 'stdio') return true;
    if (!item.url) return false;
    if (!/^https?:\/\//i.test(item.url)) return isAbsolute(item.url) || item.url.startsWith('~');
    const address = new URL(item.url);
    const host = address.hostname.replace(/^\[|\]$/g, '');
    return (
        address.protocol === 'http:' ||
        (isIP(host) ? ipaddr.process(host).range() !== 'unicast' : !host.includes('.') || /\.(?:local|internal|localhost)$/i.test(host))
    );
}

/** Inventory only, including inherited preferences. Never connect, run a script or start a tool while indexing. @private integrations */
export async function scanBooks(catalog: AgentCatalog): Promise<{ agent?: string; declaration: Declaration }[]> {
    const declarations: { agent?: string; declaration: Declaration }[] = [];
    for (const book of catalog.index.winners()) {
        if (book.kind === 'agent') {
            const agent = await resolveEffectiveAgent(catalog, '{' + book.name + '}').catch(() => undefined);
            if (agent) for (const declaration of integrationDeclarations(agent)) declarations.push({ agent: agent.name, declaration });
        } else if (book.kind === 'task') {
            for (const instruction of book.document.commitments) {
                const declaration = parseIntegrationDeclaration(instruction.keyword, instruction.body);
                if (declaration) declarations.push({ declaration: { ...declaration, source: book.relativePath } });
            }
        }
    }
    return declarations;
}
