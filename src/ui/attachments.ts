import { constants } from 'node:fs';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PtbkError } from '../common/errors.js';
import { confinePath, isPathInside, isSymbolicLink } from '../common/fs.js';
import { shortId } from '../common/ids.js';
import { runProcess } from '../common/process.js';
import type { ComposedSegment } from './composer.js';

/**
 * Extensions treated as images.
 */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.heic', '.tif', '.tiff']);

/**
 * Largest accepted attachment; larger files are rejected explicitly (never silently truncated).
 *
 * @private composer attachments
 */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

/** A readable local file acquired explicitly from a paste or a dropped path. @private composer attachments */
export type LocalAttachment = { readonly path: string; readonly bytes: number };

/** Bound file-list reads independently of how much plain text the terminal accepts. */
const MAX_FILE_LIST_CHARACTERS = 256 * 1024;

/** An absolute path (including Windows UNC) or a home-relative path that the terminal can pass through. */
const FILE_PATH_START = /^(?:file:\/\/|[/~]|[A-Za-z]:[\\/]|\\\\)/;

/** Whether a paste might be a drop represented as one or more local paths. @private composer attachments */
export function mightBeDroppedFiles(text: string): boolean {
    return text.length <= MAX_FILE_LIST_CHARACTERS && FILE_PATH_START.test(text.trimStart().replace(/^['"]/, ''));
}

/** Resolves the local filesystem entry without interpreting shell syntax (native clipboard paths are literal). */
async function localAttachment(path: string): Promise<LocalAttachment | undefined> {
    try {
        const stats = await stat(path);
        return stats.isFile() ? { path, bytes: stats.size } : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Whether a file name looks like an image.
 *
 * @private composer attachments
 */
export function isImagePath(path: string): boolean {
    return IMAGE_EXTENSIONS.has(extname(path).toLowerCase());
}

/**
 * Interprets pasted text as a dropped/pasted file path (terminals paste paths for dragged files).
 *
 * Returns the existing file, or `undefined` when the text is ordinary text.
 *
 * @private composer attachments
 */
export async function droppedFile(text: string): Promise<LocalAttachment | undefined> {
    let candidate = text.trim();
    if (!candidate || candidate.includes('\n') || candidate.length > 4096) return undefined;
    const quoted = (candidate.startsWith("'") && candidate.endsWith("'")) || (candidate.startsWith('"') && candidate.endsWith('"'));
    if (quoted) candidate = candidate.slice(1, -1);
    if (!FILE_PATH_START.test(candidate)) return undefined;
    if (candidate.startsWith('file://')) {
        try {
            return await localAttachment(fileURLToPath(candidate));
        } catch {
            return undefined;
        }
    }
    if (candidate.startsWith('~')) candidate = join(process.env.HOME ?? process.env.USERPROFILE ?? '', candidate.slice(1));
    const literal = await localAttachment(candidate);
    if (literal || process.platform === 'win32' || quoted || !candidate.includes('\\')) return literal;
    return await localAttachment(candidate.replace(/\\(.)/g, '$1'));
}

/** Resolves a terminal drop only when the entire pasted value represents readable files. @private composer attachments */
export async function droppedFiles(text: string): Promise<LocalAttachment[] | undefined> {
    if (!mightBeDroppedFiles(text)) return undefined;
    const single = await droppedFile(text);
    if (single) return [single];

    // Terminals pass paths either one per line or as shell-quoted arguments (not a shell command).
    const lines = text.trim().split(/\r?\n/).filter((line) => line.trim());
    const tokens = process.platform === 'win32' ? /"[^"]*"|'[^']*'|[^\s'"]+/g : /(?:\\.|"[^"]*"|'[^']*'|[^\s\\'"])+/g;
    const candidates = lines.length > 1 ? lines : text.match(tokens) ?? [];
    if (candidates.length < 2 || (lines.length === 1 && text.replace(tokens, '').trim())) return undefined;
    const files: LocalAttachment[] = [];
    for (const candidate of candidates) {
        const file = await droppedFile(candidate);
        if (!file) return undefined;
        files.push(file);
    }
    return files;
}

/** macOS Finder publishes URLs, including each member when multiple files were copied. */
const MACOS_CLIPBOARD_FILES = [
    "ObjC.import('AppKit');",
    'var options = $.NSDictionary.dictionaryWithObjectForKey($.NSNumber.numberWithBool(true), $.NSPasteboardURLReadingFileURLsOnlyKey);',
    'var urls = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions([$.NSURL], options);',
    'var paths = [];',
    'for (var index = 0; index < urls.count; index++) paths.push(ObjC.unwrap(urls.objectAtIndex(index).path));',
    'JSON.stringify(paths);',
].join('\n');

/** Explorer stores copied files as FileDrop; regular text and screenshots use different clipboard formats. */
const WINDOWS_CLIPBOARD_FILES = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    'ConvertTo-Json -InputObject @([System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { $_ }) -Compress',
].join('; ');

/** Native clipboard file paths, without shell expansion, recursion into copied folders or remote URL resolution. */
async function clipboardFilePaths(env: NodeJS.ProcessEnv): Promise<string[]> {
    const options = { cwd: tmpdir(), env, timeoutMs: 10_000, maxOutputBytes: MAX_FILE_LIST_CHARACTERS };
    if (process.platform === 'darwin' || process.platform === 'win32') {
        const result = process.platform === 'darwin'
            ? await runProcess('osascript', ['-l', 'JavaScript', '-e', MACOS_CLIPBOARD_FILES], options)
            : await runProcess('powershell', ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_CLIPBOARD_FILES], options);
        if (result.exitCode !== 0 || result.truncated) return [];
        try {
            const paths: unknown = JSON.parse(result.stdout);
            return Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string' && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) : [];
        } catch {
            return [];
        }
    }
    if (env.WAYLAND_DISPLAY || env.DISPLAY) {
        for (const mime of ['text/uri-list', 'x-special/gnome-copied-files']) {
            const result = env.WAYLAND_DISPLAY
                ? await runProcess('wl-paste', ['--no-newline', '--type', mime], options)
                : await runProcess('xclip', ['-selection', 'clipboard', '-t', mime, '-o'], options);
            if (result.exitCode !== 0 || result.truncated) continue;
            const paths = result.stdout.split(/\r?\n/).flatMap((line) => {
                if (!line.startsWith('file://')) return [];
                try {
                    return [fileURLToPath(line)];
                } catch {
                    return [];
                }
            });
            if (paths.length) return paths;
        }
    }
    return [];
}

/**
 * Reads an image from the system clipboard where the platform exposes it, into a temporary file.
 *
 * @private composer attachments
 */
export async function clipboardImage(env: NodeJS.ProcessEnv = process.env): Promise<{ path: string; bytes: number } | { problem: string }> {
    const directory = join(tmpdir(), `ptbk-clipboard-${process.pid}`);
    await mkdir(directory, { recursive: true });
    const path = join(directory, `clipboard-${shortId(6)}.png`);
    let result;
    if (process.platform === 'darwin') {
        const script = `set imageData to the clipboard as «class PNGf»\nset fileRef to open for access POSIX file "${path}" with write permission\nwrite imageData to fileRef\nclose access fileRef`;
        result = await runProcess('osascript', ['-e', script], { cwd: directory, env, timeoutMs: 10_000 });
    } else if (process.platform === 'win32') {
        const script = `Add-Type -AssemblyName System.Windows.Forms; $image = [System.Windows.Forms.Clipboard]::GetImage(); if ($image -eq $null) { exit 3 }; $image.Save('${path.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`;
        result = await runProcess('powershell', ['-NoProfile', '-STA', '-Command', script], { cwd: directory, env, timeoutMs: 15_000 });
    } else if (env.WAYLAND_DISPLAY) {
        result = await runProcess('sh', ['-c', `wl-paste --type image/png > "${path}"`], { cwd: directory, env, timeoutMs: 10_000 });
    } else if (env.DISPLAY) {
        result = await runProcess('sh', ['-c', `xclip -selection clipboard -t image/png -o > "${path}"`], { cwd: directory, env, timeoutMs: 10_000 });
    } else {
        return { problem: 'This terminal session has no clipboard access (no display). Attach the image by its file path with Ctrl+O instead.' };
    }
    const bytes = await stat(path).then((stats) => stats.size, () => 0);
    if (result.exitCode !== 0 || bytes === 0) {
        await rm(path, { force: true });
        return { problem: 'The clipboard holds no image (or it cannot be read here). Paste text normally, or attach a file with Ctrl+O.' };
    }
    return { path, bytes };
}

/**
 * Reads text from the system clipboard where the platform exposes it.
 *
 * @private composer attachments
 */
export async function clipboardText(env: NodeJS.ProcessEnv = process.env): Promise<{ text: string } | { problem: string }> {
    let result;
    if (process.platform === 'darwin') result = await runProcess('pbpaste', [], { cwd: tmpdir(), env, timeoutMs: 10_000 });
    else if (process.platform === 'win32') result = await runProcess('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { cwd: tmpdir(), env, timeoutMs: 15_000 });
    else if (env.WAYLAND_DISPLAY) result = await runProcess('wl-paste', ['--no-newline'], { cwd: tmpdir(), env, timeoutMs: 10_000 });
    else if (env.DISPLAY) result = await runProcess('xclip', ['-selection', 'clipboard', '-o'], { cwd: tmpdir(), env, timeoutMs: 10_000 });
    else return { problem: 'This terminal session has no clipboard access (no display). Paste with the terminal, or attach a file with Ctrl+O.' };
    if (result.exitCode !== 0) return { problem: 'The clipboard cannot be read here. Paste with the terminal, or attach a file with Ctrl+O.' };
    return { text: result.stdout };
}

/**
 * The one rich-paste acquisition behind Ctrl+V in every composer: native file selections first, then an image, then
 * text (including paths passed as text). Never pretends that a remote terminal can access the client's clipboard.
 *
 * @private composer attachments
 */
export async function richClipboard(env: NodeJS.ProcessEnv = process.env): Promise<{ kind: 'files'; files: LocalAttachment[]; skipped: number } | { kind: 'text'; text: string } | { problem: string }> {
    const paths = await clipboardFilePaths(env);
    if (paths.length) {
        const files: LocalAttachment[] = [];
        for (const path of paths) {
            const file = await localAttachment(path);
            if (file) files.push(file);
        }
        return { kind: 'files', files, skipped: paths.length - files.length };
    }
    const image = await clipboardImage(env);
    if (!('problem' in image)) return { kind: 'files', files: [image], skipped: 0 };
    const text = await clipboardText(env);
    if ('problem' in text) return { problem: image.problem.startsWith('This terminal session') ? image.problem : text.problem };
    const files = await droppedFiles(text.text);
    if (files) return { kind: 'files', files, skipped: 0 };
    if (!text.text) return { problem: 'The clipboard is empty.' };
    return { kind: 'text', text: text.text };
}

/** Rejects redirected destinations before any project asset is written. */
async function confinedAssetDirectory(root: string, directory: string): Promise<string> {
    root = resolve(root);
    if (!isPathInside(root, directory)) throw new PtbkError('The attachment folder is outside the project.', { kind: 'conflict' });
    const path = await confinePath(root, directory);
    for (let cursor = path; cursor !== root; cursor = dirname(cursor)) {
        if (await isSymbolicLink(cursor)) throw new PtbkError('The attachment folder contains a symbolic link.', { kind: 'conflict' });
    }
    return path;
}

/**
 * Copies attachments next to a document and renders the complete text with relative links at their positions.
 *
 * Pasted text stays verbatim; nothing is summarized. Returns the written files (absolute).
 *
 * @private composer attachments
 */
export async function materializeAttachments(
    segments: readonly ComposedSegment[],
    options: { readonly directory: string; readonly link: (fileName: string) => string; readonly projectRoot?: string },
): Promise<{ text: string; files: string[] }> {
    const files: string[] = [];
    const used = new Set<string>();
    let images = 0;
    let text = '';
    let directory: string | undefined;
    for (const segment of segments) {
        if (segment.type === 'text') {
            text += segment.text;
            continue;
        }
        if (!directory) {
            directory = options.projectRoot ? await confinedAssetDirectory(options.projectRoot, options.directory) : options.directory;
            await mkdir(directory, { recursive: true });
        }
        const extension = extname(segment.name || segment.path).toLowerCase();
        let base = segment.kind === 'image' ? `image-${++images}${extension || '.png'}` : basename(segment.name || segment.path).replace(/[^\w.\- ]+/g, '-').trim().replace(/[. ]+$/, '');
        // Never install a VCS control file (.git, .gitattributes, ...) or a Windows device as a project asset.
        if (!base || base.startsWith('.') || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(base)) base = `attachment${base.startsWith('.') || !base ? '' : '-'}${base}`;
        let name = base;
        for (let counter = 2;; counter++) {
            if (!used.has(name.toLowerCase())) {
                const target = join(directory, name);
                try {
                    await copyFile(segment.path, target, options.projectRoot ? constants.COPYFILE_EXCL : 0);
                    files.push(target);
                    break;
                } catch (error) {
                    if (!options.projectRoot || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                }
            }
            name = base.replace(/(\.[^.]*)?$/, `-${counter}$1`);
        }
        used.add(name.toLowerCase());
        const link = options.link(name);
        const href = /[\s()<>]/.test(link) ? `<${link}>` : link;
        text += segment.kind === 'image' ? `![Image ${images}](${href})` : `[${name}](${href})`;
    }
    return { text, files };
}

/**
 * Renders segments for transient use (prompts, answers): attachments as links to their current local paths.
 *
 * @private composer attachments
 */
export function inlineSegments(segments: readonly ComposedSegment[]): string {
    return segments.map((segment) => (segment.type === 'text' ? segment.text : `${segment.kind === 'image' ? '!' : ''}[${segment.name}](<${segment.path}>)`)).join('');
}
