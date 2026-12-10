import { createHash, randomUUID } from 'node:crypto';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { assertPrivate, createPrivateFile, ensurePrivateDirectory, readPrivateFile, removePrivateFile, writePrivateFile } from '../files.js';
import { confinePath } from '../../common/fs.js';
import type { OnboardingFile } from '../../onboarding/uploads.js';

/** A bounded draft lives only on the engine that owns the chat. @private App chat attachments */
export const MAX_CHAT_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Project-wide quota on abandoned drafts, not on sent chat assets. */
const MAX_STAGED_BYTES = 100 * 1024 * 1024;
/** Bounds metadata overhead for projects with many empty or small drafts. */
const MAX_STAGED_FILES = 80;
/** Unsent drafts can be retried after reconnecting, then are reaped on the next upload. */
const STAGED_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** The store only accepts opaque identifiers that it created, never a path from the client. */
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The v1 metadata shape for an attachment, which can be unbound or bound to a chat. @private App chat attachments */
export type ChatFile = Omit<OnboardingFile, 'purpose' | 'chatId' | 'scan'> & {
    readonly purpose: 'attachment';
    readonly chatId: string | null;
    readonly scan: { readonly status: 'pending' | 'clean' | 'infected' | 'failed'; readonly checkedAt: string | null } | null;
};

/** A sent attachment has one canonical copy in the committed chat assets. @private App chat attachments */
export type PublishedChatFile = { readonly file: ChatFile; readonly path: string; readonly project: string };

/** An uploaded name is display data and a portable leaf, never an engine file path. */
function attachmentName(name: string): string {
    const leaf = name.split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().replace(/[. ]+$/, '');
    return leaf && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(leaf) ? leaf.slice(0, 200) : 'attachment';
}

/**
 * Private, short-lived App chat uploads. The caller serializes mutations with chat sends so another request cannot
 * delete a staged source while the chat store copies it. After send, only the normal project chat asset holds bytes.
 * @private App chat attachments
 */
export class ChatUploads {
    public constructor(private readonly directory: string) {}

    /** Looks up only an engine-generated ID. */
    public async get(id: string): Promise<ChatFile | undefined> {
        if (!UPLOAD_ID.test(id)) return undefined;
        const record = await readPrivateFile(this.directory, `${id}.json`);
        return record ? JSON.parse(record) as ChatFile : undefined;
    }

    /** All complete drafts, including expired ones to be collected on the next upload. */
    public async list(): Promise<ChatFile[]> {
        const entries = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        const files = await Promise.all(entries.filter((name) => name.endsWith('.json')).map((name) => this.get(name.slice(0, -5))));
        return files.filter((file): file is ChatFile => !!file);
    }

    /** Stages one immutable blob after pruning expired records and checking the shared draft budget. */
    public async put(blob: Blob, name: string, createdBy: string): Promise<ChatFile | undefined> {
        if (blob.size > MAX_CHAT_UPLOAD_BYTES) return undefined;
        const now = Date.now();
        const files = await this.list();
        const live = files.filter((file) => now - Date.parse(file.createdAt) < STAGED_LIFETIME_MS);
        for (const expired of files.filter((file) => !live.includes(file))) await this.remove(expired.id);
        if (live.length >= MAX_STAGED_FILES || live.reduce((sum, file) => sum + file.sizeBytes, blob.size) > MAX_STAGED_BYTES) return undefined;
        await ensurePrivateDirectory(this.directory);
        const id = randomUUID();
        const bytes = Buffer.from(await blob.arrayBuffer());
        const file: ChatFile = {
            id, name: attachmentName(name), contentType: blob.type.slice(0, 255) || 'application/octet-stream',
            sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), purpose: 'attachment',
            agentId: null, chatId: null, runId: null, scan: null, versionCount: 1, createdBy, createdAt: new Date(now).toISOString(),
        };
        await createPrivateFile(this.directory, id, bytes);
        await writePrivateFile(this.directory, `${id}.json`, JSON.stringify(file)).catch(async (error: unknown) => {
            await removePrivateFile(this.directory, id);
            throw error;
        });
        return file;
    }

    /** Source to hand to the existing rich chat writer, not a path supplied by the App. */
    public async path(file: ChatFile): Promise<string> {
        if (!UPLOAD_ID.test(file.id)) throw new Error('Invalid chat upload ID.');
        const path = join(this.directory, file.id);
        await assertPrivate(this.directory, 'directory');
        await assertPrivate(path, 'file');
        return path;
    }

    /** Removes a draft after it was sent, cancelled or expired. */
    public async remove(id: string): Promise<void> {
        if (!UPLOAD_ID.test(id)) return;
        await removePrivateFile(this.directory, `${id}.json`);
        await removePrivateFile(this.directory, id);
    }
}

/** Resolves the canonical published file without leaving the project and with its original size. @private App chat attachments */
export async function publishedChatFilePath(projectRoot: string, published: PublishedChatFile): Promise<string | undefined> {
    try {
        const path = await confinePath(projectRoot, published.path);
        const info = await stat(path);
        return info.isFile() && info.size === published.file.sizeBytes ? path : undefined;
    } catch {
        return undefined;
    }
}

/** Downloads exactly the original submitted bytes even when a project file has been independently edited. @private App chat attachments */
export async function readChatFile(path: string, file: ChatFile): Promise<Uint8Array<ArrayBuffer> | undefined> {
    try {
        if (file.sizeBytes < 0 || file.sizeBytes > MAX_CHAT_UPLOAD_BYTES) return undefined;
        const handle = await open(path, 'r');
        try {
            const info = await handle.stat();
            if (!info.isFile() || info.size !== file.sizeBytes) return undefined;
            const bytes = new Uint8Array(file.sizeBytes);
            let offset = 0;
            while (offset < bytes.byteLength) {
                const { bytesRead } = await handle.read(bytes, offset, bytes.byteLength - offset, offset);
                if (!bytesRead) return undefined;
                offset += bytesRead;
            }
            return createHash('sha256').update(bytes).digest('hex') === file.sha256 ? bytes : undefined;
        } finally {
            await handle.close();
        }
    } catch {
        return undefined;
    }
}
