import { readFile } from 'node:fs/promises';

/** The engine-owned Web App Manifest, linked by the signed engine UI. @private App PWA */
export const PWA_MANIFEST_PATH = '/manifest.webmanifest';

/** The engine-owned namespace for generic launcher assets. @private App PWA */
export const PWA_ASSET_PATH = '/pwa/';

/** Exact, versioned PNG files; new icon artwork must get a new URL for installed-app updates. */
const ICONS = [
    { file: 'icon-192-v1.png', sizes: '192x192', purpose: 'any' },
    { file: 'icon-512-v1.png', sizes: '512x512', purpose: 'any' },
    { file: 'icon-maskable-512-v1.png', sizes: '512x512', purpose: 'maskable' },
] as const;

/** Whether the gateway, not the signed UI bundle, owns this path. @private App PWA */
export function isEnginePwaPath(path: string): boolean {
    return path === PWA_MANIFEST_PATH || path === '/pwa' || path.startsWith(PWA_ASSET_PATH);
}

/**
 * The per-origin app identity is independent of its mutable project name. Launch the root of the engine, regardless
 * of the page from which the user installed it. No session data or API responses are persisted for offline use.
 * @private App PWA
 */
export function pwaManifest(request: Request, projectName: string): Response {
    const manifest = {
        id: '/',
        name: projectName,
        short_name: projectName,
        start_url: '/',
        scope: '/',
        display: 'fullscreen',
        background_color: '#17386C',
        icons: ICONS.map(({ file, sizes, purpose }) => ({ src: `${PWA_ASSET_PATH}${file}`, sizes, type: 'image/png', purpose })),
    };
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(manifest), {
        headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' },
    });
}

/**
 * Serve only the explicit, public, project-independent PNG assets, never a path supplied by the requester.
 * The manifest itself stays behind the member session because its name is project metadata.
 * @private App PWA
 */
export async function pwaIcon(request: Request, path: string): Promise<Response | undefined> {
    const icon = ICONS.find(({ file }) => path === `${PWA_ASSET_PATH}${file}`);
    if (!icon) return undefined;
    const bytes = await readFile(new URL(`./pwa-assets/${icon.file}`, import.meta.url));
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
        headers: { 'content-type': 'image/png', 'content-length': String(bytes.length), 'cache-control': 'public, max-age=31536000, immutable' },
    });
}
