import type { Actor } from './access.js';
import type { UiAvailability } from './ui-loader.js';

/**
 * How often the fallback page reloads itself while the UI may still arrive, so a member never has to reload by hand
 * once it is installed (a `<meta http-equiv="refresh">`: no script, allowed by `ENGINE_UI_CSP`).
 */
const FALLBACK_REFRESH_SECONDS = 10;

/**
 * What the fallback page says about the UI, and whether it reloads itself (only while the loader can still install one).
 */
function uiAvailabilityCopy(ui: UiAvailability | undefined): { readonly text: string; readonly refresh: boolean } {
    const next = ui?.nextCheckAt ? ` Next attempt: ${ui.nextCheckAt}.` : '';
    switch (ui?.state) {
        case undefined:
        case 'ready':
            return { text: 'The engine UI is not installed yet; the engine keeps working and serves its API.', refresh: false };
        case 'installing':
            return { text: 'The engine UI is being downloaded and verified. This page opens the App by itself as soon as it is ready; the engine and its agents keep working meanwhile.', refresh: true };
        case 'waiting':
            return { text: `The newest engine UI waits for its safety delay${ui.eligibleAt ? ` until ${ui.eligibleAt}` : ''}. This page opens the App by itself once it is installed; the engine and its agents keep working meanwhile.`, refresh: true };
        case 'retrying':
            return { text: `The engine could not reach the UI release store, so the engine UI is not installed yet. It retries by itself.${next} This page opens the App as soon as the UI is ready; the engine and its agents keep working meanwhile.`, refresh: true };
        case 'blocked':
            return { text: `The engine refused the available engine UI release (${ui.reason ?? 'unknown reason'}) and keeps no other verified UI. It retries by itself.${next} The engine and its agents keep working meanwhile; details are in GET /api/v1/security (ui.lastUpdateCheck).`, refresh: true };
        case 'manual':
            return { text: 'UI updates are set to manual (PTBK_UPDATE_POLICY=manual) and no engine UI is installed: the owner has to approve the first UI install. The engine and its agents keep working meanwhile.', refresh: false };
        case 'unconfigured':
            return { text: 'This engine build has no engine UI trust policy or release store, so it does not install an engine UI. The engine keeps working and serves its API.', refresh: false };
    }
}

/**
 * Escapes text for HTML element content and attribute values.
 */
function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (character) => `&#${String(character.charCodeAt(0))};`);
}

/**
 * The engine's own page for a signed-in member while no verified engine UI bundle is installed: who is signed in, the
 * engine and the way to the API, under `ENGINE_UI_CSP` (no script, no inline style). Non-document requests get 404.
 *
 * @private App web origin
 */
export function engineHomePage(request: Request, actor: Actor, engine: { readonly name: string; readonly engineId?: string; readonly uiProblem?: string; readonly ui?: UiAvailability }): Response {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    if (url.pathname !== '/' && !(request.headers.get('accept') ?? '').includes('text/html')) return new Response('Not found\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const copy = uiAvailabilityCopy(engine.ui);
    const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${!engine.uiProblem && copy.refresh ? `<meta http-equiv="refresh" content="${String(FALLBACK_REFRESH_SECONDS)}">\n` : ''}<title>${escapeHtml(engine.name)} · Promptbook engine</title>
</head>
<body>
<main>
<h1>${escapeHtml(engine.name)}</h1>
<p>You are signed in to this Promptbook engine as <strong>${escapeHtml(actor.displayName)}</strong> (${escapeHtml(actor.role)}).</p>
<p>${escapeHtml(engine.uiProblem ?? copy.text)}</p>
${engine.engineId ? `<p>Engine ID: <code>${escapeHtml(engine.engineId)}</code></p>` : ''}
<p><a href="/api/v1/engine">Engine information</a> · <a href="/api/v1/me">Your access</a></p>
<form method="post" action="/auth/sign-out"><button type="submit">Sign out</button></form>
</main>
</body>
</html>
`;
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
