import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent } from 'undici';

/** No link-local, metadata, multicast or unspecified destinations, even with owner consent. */
function allowed(address: string, local: boolean, plain: boolean): boolean {
    const range = ipaddr.process(address).range();
    return plain ? local && range === 'loopback' : range === 'unicast' || (local && ['private', 'loopback', 'uniqueLocal'].includes(range));
}

/** Validate the address actually selected for the socket. A separate DNS preflight would allow rebinding. */
function dispatcher(local: boolean, plain: boolean): Agent {
    return new Agent({
        connect: {
            timeout: 10_000,
            lookup(host, options, done) {
                lookup(host, { ...options, all: true }, (error, records) => {
                    if (error) return done(error, '', 0);
                    const safe = records.filter(({ address }) => allowed(address, local, plain));
                    if (!safe.length) return done(new Error('Destination requires approval or is forbidden.'), '', 0);
                    if (options.all) done(null, safe);
                    else done(null, safe[0].address, safe[0].family);
                });
            },
        },
    });
}
const external = dispatcher(false, false);
const approved = dispatcher(true, false);
const loopback = dispatcher(true, true);

/** Shared transport policy for MCP, skills and Wallet discovery. @private integrations */
export async function protectedFetch(input: string | URL | Request, init?: RequestInit, allowPrivate = false): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : input);
    const plain = url.protocol === 'http:';
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if ((plain ? !allowPrivate : url.protocol !== 'https:') || url.username || url.password || (isIP(host) && !allowed(host, allowPrivate, plain))) {
        throw new Error('Forbidden integration destination. Use HTTPS or approve a loopback service.');
    }
    const options = { ...init, redirect: 'error' as const, dispatcher: plain ? loopback : allowPrivate ? approved : external };
    return fetch(input, options);
}
