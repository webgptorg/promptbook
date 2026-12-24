import { withdrawnKeyword } from '../book/commitments.js';
import type { BookDocument } from '../book/parse.js';
import { normalizeAgentName, parseReferenceValue } from '../book/references.js';

/** Ordered, repeatable Book integration instructions. @private Book language */
export const INTEGRATION_KEYWORDS = ['USE', 'USE MCP', 'USE REST', 'SKILL', 'SKILL MCP'] as const;

/** A Book preference, before any lookup, I/O or authorization by the owning project. @private integrations */
export type IntegrationDeclaration = {
    readonly keyword: (typeof INTEGRATION_KEYWORDS)[number];
    readonly kind: 'reference' | 'url' | 'path' | 'text' | 'invalid';
    /** Original name without reference delimiters, literal address, path or instruction text. */
    readonly value: string;
    /** Book comparison key for explicit references only. */
    readonly normalized?: string;
    /** Server display name for a named skill obtained through MCP. */
    readonly server?: string;
    /** Optional guidance following a reference or address. */
    readonly note?: string;
    /** Relative path of the declaring Book, retained through IMPORT and FROM. */
    readonly source?: string;
    /** A non-secret diagnostic for an unusable declaration. */
    readonly problem?: string;
};

/** Read one explicit Book reference and any remaining content. Bare words are descriptions, never guessed IDs. */
function leadingReference(text: string) {
    const raw = /^(\{[^{}\r\n]+\}|@[^\s@{}]+)(?=\s|$)/u.exec(text)?.[0];
    if (!raw) return undefined;
    const reference = parseReferenceValue(raw);
    return reference ? { reference, rest: text.slice(raw.length).trim() } : undefined;
}

/** Unwrap only a complete outer Markdown fence. Literal content can itself begin with a path, URL or reference. */
function unwrapped(text: string): string | undefined {
    const lines = text.split(/\r?\n/);
    const marker = /^(`{3,}|~{3,})/.exec(lines[0]!)?.[1];
    if (!marker || lines.length < 2) return undefined;
    const end = lines.findIndex((line, index) => index > 0 && line.trim().length >= marker.length && !line.trim().replaceAll(marker[0]!, ''));
    return end === lines.length - 1 ? lines.slice(1, -1).join('\n').trim() : undefined;
}

/**
 * Interpret an already parsed commitment. The shared parser determines boundaries, including literal lines.
 * Invalid references never fall through to automatic lookup or an executable address.
 *
 * @private integrations
 */
export function parseIntegrationDeclaration(keyword: string, text: string): IntegrationDeclaration | undefined {
    const key = INTEGRATION_KEYWORDS.find((candidate) => candidate === keyword);
    if (!key) return undefined;
    const invalid = (problem: string): IntegrationDeclaration => ({ keyword: key, kind: 'invalid', value: '', problem });
    if (key === 'USE REST') return invalid('USE REST is reserved. REST integrations are not supported yet.');
    const body = text.trim();
    const literal = unwrapped(body);
    if (!body || literal === '') return invalid(`${key} needs a nonempty value.`);
    const first = leadingReference(body);
    if (key === 'SKILL MCP') {
        const second = first && leadingReference(first.rest);
        if (!first || !second) return invalid('SKILL MCP needs two references, e.g. SKILL MCP {Company CRM} {Review invoices}.');
        return { keyword: key, kind: 'reference', server: first.reference.name, value: second.reference.name, normalized: second.reference.normalized, ...(second.rest ? { note: second.rest } : {}) };
    }
    if (literal !== undefined) return { keyword: key, kind: 'text', value: literal };
    if (first) return { keyword: key, kind: 'reference', value: first.reference.name, normalized: first.reference.normalized, ...(first.rest ? { note: first.rest } : {}) };
    if (/^[@{]/.test(body)) return invalid(`${key} needs a valid reference such as @Name or {Multi Word Name}. Use a fenced block for literal text.`);
    const line = body.split(/\r?\n/, 1)[0]!;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(line)) {
        const address = line.split(/\s/, 1)[0]!;
        let url: URL;
        try {
            url = new URL(address);
        } catch {
            return invalid(`${key} needs a valid address.`);
        }
        if (!['http:', 'https:'].includes(url.protocol)) return invalid(`${key} needs an HTTP or HTTPS address.`);
        if (url.username || url.password || /[?#\\]/.test(address)) {
            return invalid(`${key} needs an address without credentials, query, fragment or backslashes. Configure access in Wallet.`);
        }
        const note = body.slice(address.length).trim();
        return { keyword: key, kind: 'url', value: address, ...(note ? { note } : {}) };
    }
    if (/^(?:\.{1,2}|~|[A-Za-z]:)?[\\/]/.test(line) || /^[^\s]+[\\/][^\s]*$/.test(line) || line === 'SKILL.md') {
        const note = body.slice(line.length).trim();
        return { keyword: key, kind: 'path', value: line.trim(), ...(note ? { note } : {}) };
    }
    return { keyword: key, kind: 'text', value: body };
}

/**
 * Blank only integration targets for Book-link navigation and the entity graph. Keep references occurring in
 * annotations, and preserve the original UTF-16 offsets including CRLF. Highlighting still sees the raw spellings.
 *
 * @private Book language
 */
export function maskIntegrationReferences(source: string, document: Pick<BookDocument, 'commitments'>): string {
    let lines: string[] | undefined;
    for (const item of document.commitments) {
        const keyword = item.keyword === 'DELETE' ? withdrawnKeyword(item.written) : item.keyword;
        if (!keyword || parseIntegrationDeclaration(keyword, item.body)?.kind !== 'reference') continue;
        lines ??= source.split('\n');
        let count = keyword === 'SKILL MCP' ? 2 : 1;
        for (let index = item.startLine; index < item.endLine && count; index++) {
            let line = lines[index]!;
            let offset = index === item.startLine ? item.written.length : 0;
            while (count && line.slice(offset).trim()) {
                const content = line.slice(offset).trimStart();
                const token = leadingReference(content);
                if (!token) break;
                offset = line.length - content.length;
                const length = token.reference.raw.length;
                line = line.slice(0, offset) + ' '.repeat(length) + line.slice(offset + length);
                offset += length;
                count--;
            }
            lines[index] = line;
        }
    }
    return lines?.join('\n') ?? source;
}

/** A minimal structural type keeps the Book editor's parser independent of the Node runtime. */
type InstructionSource = { readonly instructions: readonly { readonly keyword: string; readonly text: string; readonly source: string }[] };

/** Read declarations from an already composed role, including effective imports, withdrawals and task context. @private integrations */
export function integrationDeclarations(agent: InstructionSource): IntegrationDeclaration[] {
    return agent.instructions.flatMap((instruction) => {
        const declaration = parseIntegrationDeclaration(instruction.keyword, instruction.text);
        return declaration ? [{ ...declaration, source: instruction.source }] : [];
    });
}

/** Compare integration withdrawals without folding case-sensitive URLs, paths or script contents. @private Book language */
export function matchesIntegrationWithdrawal(keyword: string, original: string, target: string): boolean {
    const left = parseIntegrationDeclaration(keyword, original);
    const right = parseIntegrationDeclaration(keyword, target);
    if (left?.kind !== 'reference' || right?.kind !== 'reference') return original.trim() === target.trim();
    return left.normalized === right.normalized && normalizeAgentName(left.server ?? '') === normalizeAgentName(right.server ?? '') && (!right.note || left.note === right.note);
}

/** Render a preference without exposing URL credentials, local installation paths or a literal invalid declaration. @private integrations */
export function integrationPrompt(declaration: IntegrationDeclaration): string | undefined {
    if (declaration.kind === 'invalid') return undefined;
    if (declaration.kind === 'text') return declaration.value;
    const target = declaration.kind === 'reference'
        ? [declaration.server, declaration.value].filter(Boolean).join(' / ')
        : declaration.kind === 'url' ? new URL(declaration.value).origin : undefined;
    return [target, declaration.note].filter(Boolean).join(' — ') || undefined;
}
