/**
 * Recognizes the loopback aliases used for local Agent Server development.
 */
export function isLocalDevelopmentHost(host: string | null): boolean {
    const normalizedHost = host?.trim().toLowerCase();
    return !!normalizedHost && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/u.test(normalizedHost);
}

/**
 * Recognizes real IP literals, with an optional port in an HTTP Host value.
 */
export function isIpAddressHost(host: string | null): boolean {
    const normalizedHost = host?.trim();
    if (!normalizedHost) {
        return false;
    }

    const bracketedHost = normalizedHost.match(/^\[([\da-f:.]+)\](?::\d+)?$/iu)?.[1];
    const ipv4Host = normalizedHost.match(/^([\d.]+)(?::\d+)?$/u)?.[1];
    if (ipv4Host) {
        const segments = ipv4Host.split('.');
        return (
            segments.length === 4 &&
            segments.every((segment) => /^(?:0|[1-9]\d{0,2})$/u.test(segment) && Number(segment) <= 255)
        );
    }

    const ipv6Host = bracketedHost ?? normalizedHost;
    if (!ipv6Host.includes(':') || !/^[\da-f:.]+$/iu.test(ipv6Host)) {
        return false;
    }

    // URL parses a bracketed IPv6 literal without requiring a Node-only module in shared bundles.
    try {
        return new URL(`http://[${ipv6Host}]/`).hostname.startsWith('[');
    } catch {
        return false;
    }
}
