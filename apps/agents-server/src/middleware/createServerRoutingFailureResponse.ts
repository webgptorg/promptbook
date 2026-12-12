import { NextResponse } from 'next/server';

/**
 * Expected host rejection or dependency failure distinguished by the routing boundary.
 */
export type MiddlewareRoutingFailure =
    | { readonly kind: 'unknown-host' }
    | { readonly kind: 'registry-unavailable' | 'custom-domain-unavailable'; readonly error: unknown };

/**
 * Milliseconds between equivalent routing dependency reports in one process.
 */
const ROUTING_FAILURE_REPORT_INTERVAL_MS = 60_000;

/**
 * The last report per dependency, independent of the client-controlled host value.
 */
const lastRoutingFailureReportByKind = new Map<string, number>();

/**
 * Stops rejected requests before parsing tenant auth or rendering a Next.js error page.
 * Confirmed misses remain visible through the 421 response in access logs, not Sentry.
 */
export function createServerRoutingFailureResponse(failure: MiddlewareRoutingFailure): NextResponse {
    const headers = { 'Cache-Control': 'no-store' };
    if (failure.kind === 'unknown-host') {
        return new NextResponse('Misdirected Request', { status: 421, headers });
    }

    const now = Date.now();
    const lastReport = lastRoutingFailureReportByKind.get(failure.kind);
    if (lastReport === undefined || now - lastReport >= ROUTING_FAILURE_REPORT_INTERVAL_MS) {
        lastRoutingFailureReportByKind.set(failure.kind, now);
        console.error('Agents Server host routing dependency failed', { kind: failure.kind, error: failure.error });
    }

    return new NextResponse('Service Unavailable', { status: 503, headers });
}
