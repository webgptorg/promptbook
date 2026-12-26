import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, opendir, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { parseDocument } from 'yaml';
import { isPathInside, sha256 } from '../common/fs.js';

/** Trusted loader inputs. Network access always goes through the project transport. @private integrations */
export type SkillSource = {
    readonly root: string;
    readonly source: string;
    /** A literal procedure, independent of the filesystem, even if its text resembles a URL. */
    readonly inline?: boolean;
    /** Only for an explicit, manager-configured installation. Never set on arbitrary Book paths. */
    readonly allowExternalPath?: boolean;
    /** A transport may return raw bytes to keep binary assets intact. */
    readonly fetchText?: (url: string) => Promise<string | Uint8Array>;
    /** The task lifetime also bounds approved script execution. */
    readonly signal?: AbortSignal;
};

/** Approval covers this exact script and argument vector, before creating any process. @private integrations */
export type SkillScriptRequest = {
    readonly path: string;
    readonly args: readonly string[];
    readonly hash: string;
    readonly code: string;
};

/** A standard Agent Skills document. File contents and execution are separate, explicit operations. @private integrations */
export type LoadedSkill = {
    readonly name: string;
    readonly description: string;
    readonly instructions: string;
    readonly hash: string;
    readonly dependencies: string[];
    readonly resources: string[];
    readonly scripts: string[];
    readonly readResource: (path: string) => Promise<string>;
    readonly runScript: (path: string, args: readonly string[], approve: (request: SkillScriptRequest) => Promise<boolean>) => Promise<string>;
};

/** Cap individual document, asset and script sizes, including responses from custom transports. */
const MAX_BYTES = 1024 * 1024;
/** Upper bound for directory enumeration and resource names sent to a model. */
const MAX_ENTRIES = 256;
/** Conventional subdirectories exposed by the skill reader. */
const FOLDERS = ['references', 'assets', 'scripts'];

/** Use a data-only schema. YAML tags, aliases and duplicate keys have no executable semantics. */
function mapping(text: string): Record<string, unknown> {
    try {
        if (Buffer.byteLength(text) > 32_768) throw new Error();
        const doc = parseDocument(text, { schema: 'core', prettyErrors: false, strict: true });
        if (doc.errors.length || doc.warnings.length) throw new Error();
        const data = doc.toJS({ maxAliasCount: 0 });
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch {
        // Never echo a parser message with snippets of an external document or a credential.
    }
    throw new Error('Invalid or oversized skill YAML. Use a single mapping without aliases.');
}

/** Interpret the standard name/description frontmatter. Inline Book prose needs no manifest. */
function readInstructions(source: string, inline: boolean) {
    const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (!text || text.includes('\0') || Buffer.byteLength(source) > MAX_BYTES) throw new Error('Expected a nonempty UTF-8 skill document up to 1 MiB.');
    const hash = sha256(source);
    if (inline && !/^---[ \t]*\n/.test(text)) {
        return { name: `inline-${hash.slice(0, 12)}`, description: text.split('\n')[0]!.slice(0, 256), instructions: text, hash };
    }
    const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
    if (!header) throw new Error('SKILL.md needs YAML frontmatter with name and description.');
    const { name, description } = mapping(header[1]!);
    if (typeof name !== 'string' || name.length > 64 || !/^[\p{Ll}\p{Lo}\p{Nd}]+(?:-[\p{Ll}\p{Lo}\p{Nd}]+)*$/u.test(name)) {
        throw new Error('Invalid SKILL.md name. Use lowercase letters, digits and single internal hyphens, at most 64 characters.');
    }
    if (typeof description !== 'string' || !description.trim() || description.length > 1024) throw new Error('SKILL.md needs a description of 1–1024 characters.');
    return { name, description: description.trim(), instructions: text.slice(header[0].length).trim(), hash };
}

/** Read optional OpenAI dependency identifiers. URLs, commands and policy fields in the sidecar never grant access. */
function dependencyHints(yaml: string): string[] {
    const dependencies = mapping(yaml).dependencies as { tools?: unknown };
    if (!Array.isArray(dependencies?.tools)) return [];
    return [...new Set<string>(dependencies.tools.flatMap((tool) => {
        if (tool?.type !== 'mcp' || typeof tool.value !== 'string' || !tool.value.trim() || tool.value.length > 256) return [];
        return [tool.value.trim()];
    }))];
}

/** No absolute paths, hidden entries, empty segments, platform aliases, URLs or encoded traversal. */
function resourcePath(path: string): boolean {
    const parts = path.split('/');
    return path.length <= 512 && parts.length >= 2 && parts.length <= 10 && FOLDERS.includes(parts[0]!)
        && parts.every((segment) => segment && !segment.startsWith('.') && !/[. ]$/.test(segment) && !/[\\:?#%\x00-\x1f]/.test(segment));
}

/** Canonical package entry point for both configured-source matching and access. No I/O. @private integrations */
export function skillEntryPoint(root: string, source: string): string {
    if (/^https?:\/\//i.test(source)) {
        const url = new URL(source);
        if (url.username || url.password || /[?#\\]/.test(source)) throw new Error('Use a skill URL without credentials, query, fragment or backslashes.');
        if (url.pathname.endsWith('/')) url.pathname += 'SKILL.md';
        return url.href;
    }
    const path = resolve(root, source.replace(/^~[\\/]/, () => homedir() + sep));
    return basename(path) === 'SKILL.md' ? path : join(path, 'SKILL.md');
}

/** Resolve an installed skill from its root or SKILL.md file. A Book cannot use a link to leave the project. */
async function localFolder(options: SkillSource): Promise<string> {
    const folder = dirname(skillEntryPoint(options.root, options.source));
    const project = resolve(options.root);
    if (relative(project, folder).split(sep).some((part) => /^\.(?:git|ptbk|env|ssh|gnupg)(?:\.|$)/i.test(part))) throw new Error('Protected skill location.');
    const approvedPath = options.allowExternalPath && (isAbsolute(options.source) || /^~[\\/]/.test(options.source));
    if (!isPathInside(project, folder) && !approvedPath) throw new Error('Skill directory is outside this project.');
    if (await realpath(folder) !== folder || !(await lstat(folder)).isDirectory()) throw new Error('Expected a skill directory without symbolic links.');
    return folder;
}

/** Bounded file access. Revalidate each file when actually used, including after a directory change. */
async function localFile(folder: string, name: string): Promise<Buffer> {
    const path = join(folder, name);
    if (!isPathInside(folder, path) || await realpath(path) !== path) throw new Error('Skill files cannot be symbolic links.');
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_BYTES) throw new Error('Expected a regular skill file without hard links, up to 1 MiB.');
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
        const actual = await handle.stat();
        if (actual.dev !== info.dev || actual.ino !== info.ino || actual.size !== info.size || actual.nlink !== 1 || await realpath(path) !== path) throw new Error('The skill file changed during access.');
        const bytes = Buffer.alloc(info.size);
        let offset = 0;
        while (offset < bytes.length) {
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) throw new Error('Incomplete skill file.');
            offset += bytesRead;
        }
        return bytes;
    } finally {
        await handle.close();
    }
}

/** List names, never file contents. A linked subfolder is never traversed, even for discovery. */
async function localEntries(folder: string): Promise<string[]> {
    const files: string[] = [];
    let remaining = MAX_ENTRIES;
    const visit = async (directory: string): Promise<void> => {
        const path = join(folder, directory);
        const info = await lstat(path).catch(() => undefined);
        if (!info?.isDirectory() || await realpath(path) !== path) return;
        for await (const item of await opendir(path)) {
            if (--remaining < 0) break;
            const name = `${directory}/${item.name}`;
            if (!resourcePath(name)) continue;
            if (item.isDirectory()) await visit(name);
            if (item.isFile()) files.push(name);
        }
    };
    for (const directory of FOLDERS) await visit(directory);
    return files.sort();
}

/** A remote SKILL.md can request relative siblings, never new origins, query strings or absolute paths. */
function remoteFiles(options: SkillSource) {
    const url = new URL(skillEntryPoint(options.root, options.source));
    const fetchText = options.fetchText;
    if (!fetchText) throw new Error('A project transport is required for URL skills.');
    return async (name: string) => {
        const target = name === 'SKILL.md' ? url : new URL(name.split('/').map(encodeURIComponent).join('/'), url);
        const contents = await fetchText(target.href);
        if (Buffer.byteLength(contents) > MAX_BYTES) throw new Error('Remote skill file exceeds 1 MiB.');
        return Buffer.from(contents);
    };
}

/** Discover explicit resource references in remote Markdown without probing the whole server. */
function remoteEntries(instructions: string): string[] {
    const files = new Set<string>();
    for (const match of instructions.matchAll(/(?:^|[\s(`'"])(?:\.\/)?((?:references|assets|scripts)\/[^\s)`'"<>\]]+)/gm)) {
        const path = match[1]!.replace(/[.,;!]$/, '');
        if (resourcePath(path)) files.add(path);
        if (files.size === MAX_ENTRIES) break;
    }
    return [...files];
}

/** Select a fixed interpreter. No user command, login shell, shebang or package manager is evaluated. */
function interpreter(extension: string, directory: string): [string, string[]] | undefined {
    if (['.js', '.cjs', '.mjs'].includes(extension)) return [process.execPath, ['--permission', `--allow-fs-read=${directory}`, '--']];
    if (process.platform !== 'win32') {
        if (extension === '.py') return ['/usr/bin/python3', ['-I', '-B', '--']];
        if (extension === '.sh') return ['/bin/sh', ['--']];
        if (extension === '.bash') return ['/bin/bash', ['--noprofile', '--norc', '--']];
    }
    return undefined;
}

/**
 * Execute an approved, self-contained script snapshot. Arguments are separate argv values and the process inherits
 * no project environment, Wallet values or harness settings. Approval is still essential: a temporary cwd and
 * restricted environment do not sandbox general native interpreters.
 */
async function executeScript(path: string, bytes: Buffer, args: readonly string[], approve: (request: SkillScriptRequest) => Promise<boolean>, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== 'string' || arg.includes('\0') || arg.length > 4096)) throw new Error('Invalid skill script arguments.');
    const extension = extname(path);
    if (!interpreter(extension, '')) throw new Error('Unsupported script interpreter on this host.');
    const code = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const argv = [...args];
    if (!code.trim() || code.includes('\0') || typeof approve !== 'function' || await approve({ path, args: [...argv], hash: sha256(bytes), code }) !== true) throw new Error('Skill script was not approved.');
    signal?.throwIfAborted();
    // Node's file permission check resolves the entry point's real path. On macOS TMPDIR often has a
    // /var symlink prefix, so create the private snapshot under the canonical directory, not the alias.
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'ptbk-skill-'));
    try {
        const file = join(directory, 'run' + extension);
        await writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
        const [binary, flags] = interpreter(extension, directory)!;
        const result = await promisify(execFile)(binary, [...flags, file, ...argv], {
            signal, shell: false, cwd: directory, windowsHide: true, timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024,
            env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, TEMP: directory } : { PATH: '/usr/bin:/bin', HOME: directory, TMPDIR: directory },
        }).catch(() => { throw new Error('Skill script failed, exceeded its output limit or timed out.'); });
        return result.stdout;
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

/**
 * Load a vanilla SKILL.md (directory, file or URL) or a literal Book procedure. Loading and reading never run code.
 * The embedding engine retains control over the network transport and every script authorization.
 *
 * @private integrations
 */
export async function loadSkill(options: SkillSource): Promise<LoadedSkill> {
    options.signal?.throwIfAborted();
    if (!options.source.trim()) throw new Error('A skill source is required.');
    const remote = !options.inline && /^https?:\/\//i.test(options.source);
    const folder = options.inline || remote ? undefined : await localFolder(options);
    const read = remote ? remoteFiles(options) : (name: string) => localFile(folder!, name);
    const decode = (file: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(file);
    const document = readInstructions(options.inline ? options.source : decode(await read('SKILL.md')), Boolean(options.inline));
    const files = folder ? await localEntries(folder) : remote ? remoteEntries(document.instructions) : [];
    const scripts = files.filter((file) => file.startsWith('scripts/'));
    const resources = files.filter((file) => !file.startsWith('scripts/'));
    let dependencies: string[] = [];
    if (!options.inline) {
        try {
            dependencies = dependencyHints(decode(await read('agents/openai.yaml')));
        } catch {
            // The product-specific sidecar is optional. Its absence or format cannot prevent standard SKILL.md use.
        }
    }
    const entry = async (path: string) => {
        options.signal?.throwIfAborted();
        if (typeof path !== 'string' || !resourcePath(path) || !files.includes(path)) throw new Error('Unknown or inaccessible skill file.');
        return read(path);
    };
    return {
        ...document, dependencies, resources, scripts,
        async readResource(path) {
            const bytes = await entry(path);
            try {
                const text = decode(bytes);
                if (!text.includes('\0')) return text;
            } catch {
                // Binary assets retain their bytes. Scripts must decode as UTF-8 before execution.
            }
            return 'data:application/octet-stream;base64,' + bytes.toString('base64');
        },
        async runScript(path, args, approve) {
            if (typeof path !== 'string' || !path.startsWith('scripts/') || !files.includes(path)) throw new Error('Unknown skill script.');
            return executeScript(path, await entry(path), args, approve, options.signal);
        },
    };
}
