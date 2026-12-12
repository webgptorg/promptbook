import { isIpAddressHost, isLocalDevelopmentHost } from './serverRequestHost';

describe('server request hosts', () => {
    it.each(['192.0.2.1', '192.0.2.1:8080', '2001:db8::1', '[2001:db8::1]:8080', '[::ffff:192.0.2.1]'])(
        'preserves raw IP routing for %s',
        (host) => expect(isIpAddressHost(host)).toBe(true),
    );

    it.each(['unknown.invalid', 'unknown.invalid:8080', '192.0.2.256', '[192.0.2.1]', '::invalid', '[::1]extra'])(
        'does not treat non-IP host %s as a raw IP',
        (host) => expect(isIpAddressHost(host)).toBe(false),
    );

    it('recognizes loopback with an optional port', () => {
        expect(isLocalDevelopmentHost('localhost:8080')).toBe(true);
        expect(isLocalDevelopmentHost('[::1]:8080')).toBe(true);
        expect(isLocalDevelopmentHost('localhost.invalid:8080')).toBe(false);
    });
});
