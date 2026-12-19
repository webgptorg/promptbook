import { createRedactor } from '../common/redact.js';
import { pluginDefaultRow } from '../engine/routing.js';
import { functionalCheck, type PreparatoryCall } from '../harness/preparation.js';
import { availabilityFromFailure } from '../harness/availability.js';
import type { HarnessAvailability, HarnessContext, HarnessInspection, HarnessPlugin } from '../harness/types.js';

/** Single-line bounded diagnostic for a contract prompt. */
function diagnostic(text: string): string {
    // eslint-disable-next-line no-control-regex -- Terminal control bytes cannot be displayed in the browser.
    return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
}

/** The checked invocation, deferred verification, or a bounded explanation safe for the owner. @private onboarding */
export type Verification = { call: PreparatoryCall; diagnostic?: undefined; availability?: undefined }
    | { call?: undefined; diagnostic: string; availability: HarnessAvailability }
    | { call?: undefined; diagnostic: string; availability?: undefined };

/** Redacts provider text returned to onboarding clients, including an API key still being checked. */
function safeDiagnostic(text: string, context: HarnessContext): string {
    return diagnostic(createRedactor([], context.env)(text).replace(/https?:\/\/[^\s<>"']+/gi, '[provider URL]')) || 'The CLI could not verify a response.';
}

/** Tests the selected provider through the real CLI without retaining its output or credentials. @private onboarding */
export async function verifyHarness(plugin: HarnessPlugin, context: HarnessContext, inspection: HarnessInspection, timeoutMs?: number): Promise<Verification> {
    context.signal?.throwIfAborted();
    if (!inspection.usable || (context.tool?.authentication === 'NATIVE' && inspection.authentication === 'api')) {
        // A provider/network failure during inspection may also be temporary. Do not mask an explicit missing
        // executable or rejected authentication and do not claim a live response was verified.
        const detail = safeDiagnostic(inspection.summary, context);
        const availability = inspection.installed && inspection.authenticated !== false && inspection.problem === 'error'
            && !(context.tool?.authentication === 'NATIVE' && inspection.authentication === 'api') ? availabilityFromFailure(inspection.summary) : undefined;
        return availability ? { diagnostic: detail, availability } : { diagnostic: detail };
    }
    const api = context.tool?.authentication === 'API_KEY' ? plugin.setupApiKey : undefined;
    const catalog = !api?.model && plugin.modelCatalog === 'complete' && plugin.listModels ? await plugin.listModels(context).catch(() => []) : [];
    const row = pluginDefaultRow(plugin, catalog);
    const call = { plugin, inspection, env: context.env, signal: context.signal, baseUrl: context.tool?.baseUrl, model: api?.model ?? row.model, thinkingLevel: api?.thinkingLevel ?? row.thinking };
    const check = await functionalCheck({ ...call, timeoutMs, ...(context.tool?.authentication === 'NATIVE' ? { modelCandidates: catalog } : {}) });
    if (check.ok) return { call: { ...call, model: check.model ?? call.model } };
    // A pasted key and provider URLs with transient challenges must never return to the form.
    const detail = safeDiagnostic(check.summary, context);
    return check.availability ? { diagnostic: detail, availability: check.availability } : { diagnostic: detail };
}
