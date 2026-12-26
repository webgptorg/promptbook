import { readFile } from 'node:fs/promises';
import { projectSetupCopy } from '../../onboarding/project-setup-copy.js';
import type { OnboardingSession } from '../../onboarding/session.js';
import type { Actor } from './access.js';
import { engineHomePage } from './documents.js';
import { harnessTerminalPage } from './harness-terminal.js';
import type { UiLoader } from './ui-loader.js';

/** Serves the platform's verified UI first, behind the caller's passkey gateway. @private App web origin */
export async function onboardingDocuments(request: Request, actor: Actor, session: OnboardingSession, ui: Pick<UiLoader, 'serve'> & Partial<Pick<UiLoader, 'availability'>>, engineId: string): Promise<Response> {
    return (await harnessTerminalPage(request, actor, session)) ?? (await ui.serve(request)) ?? (await onboardingPage(request)) ?? engineHomePage(request, actor, { name: projectSetupCopy.name, engineId, ui: ui.availability?.() });
}

/**
 * Minimal first-run page shipped with the engine. It uses the signed UI's authenticated API contract
 * while a verified App bundle is unavailable.
 *
 * @private App web origin
 */
export async function onboardingPage(request: Request): Promise<Response | undefined> {
    if (!['GET', 'HEAD'].includes(request.method)) return undefined;
    const path = new URL(request.url).pathname;
    const headers = { 'cache-control': 'no-store' };
    if (path === '/_ptbk/onboarding.js') {
        const script = request.method === 'HEAD' ? null : await readFile(new URL('./onboarding-browser.js', import.meta.url), 'utf8');
        return new Response(script, { headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' } });
    }
    if (path !== '/' && path !== '/onboarding') return undefined;
    const html = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>' + projectSetupCopy.name + ' · Promptbook</title><script type="module" src="/_ptbk/onboarding.js"></script></head>' +
        '<body><header><p>Promptbook</p></header><main><p>Loading project setup…</p></main></body></html>';
    return new Response(request.method === 'HEAD' ? null : html, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}
