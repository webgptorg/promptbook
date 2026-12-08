import { withSentryConfig } from '@sentry/nextjs';
import type { NextConfig } from 'next';
import { readdirSync } from 'fs';
import path from 'path';
import { SENTRY_ORGANIZATION, SENTRY_PROJECT } from './src/utils/errorReporting/sentrySdkConfig';

/**
 * Next.js build output directory.
 *
 * E2E runs can override this to isolate their build artifacts from local dev servers on Windows,
 * which prevents `.next/trace` file locking collisions.
 */
const nextDistDir = process.env.NEXT_DIST_DIR || '.next';

/**
 * Dependency root passed by `ptbk agents-server` when the bundled app is copied into a project cache.
 */
const agentsServerNodeModulesPath = process.env.PTBK_AGENTS_SERVER_NODE_MODULES_PATH;

/**
 * Whether the CLI-owned build should skip duplicate validation already covered by repository tests.
 */
const isNextValidationIgnored = process.env.PTBK_AGENTS_SERVER_IGNORE_NEXT_VALIDATION === 'true';

/**
 * Whether one isolated CLI production build should avoid writing a webpack filesystem cache that no later release can reuse.
 */
const isWebpackFilesystemCacheDisabled = process.env.PTBK_AGENTS_SERVER_DISABLE_WEBPACK_FILESYSTEM_CACHE === 'true';

/**
 * Optional worker count override for CLI-owned production builds on memory-constrained VPS hosts.
 */
const AGENTS_SERVER_BUILD_WORKER_COUNT = parseAgentsServerBuildWorkerCount(
    process.env.PTBK_AGENTS_SERVER_BUILD_WORKER_COUNT,
);

/**
 * Whether this build has to stay inside a small memory budget.
 *
 * Standalone VPS self-updates request a single build worker because they compile the replacement
 * server while the current one is still serving traffic, so such a build must not start additional
 * concurrent work either.
 */
const IS_MEMORY_CONSTRAINED_BUILD = AGENTS_SERVER_BUILD_WORKER_COUNT === 1;

/**
 * Whether Sentry source maps can be uploaded during production builds.
 */
const IS_SENTRY_SOURCE_MAP_UPLOAD_ENABLED = Boolean(process.env.SENTRY_AUTH_TOKEN);

/**
 * Exact aliases for local generated Promptbook package entrypoints.
 */
const promptbookLocalPackageAliases = createPromptbookLocalPackageAliases();

/**
 * Map of next config.
 */
const nextConfig: NextConfig = {
    // output: 'standalone',
    // <- TODO: [🐱‍🚀][🧠] How to properly build Next.js app, for both Vercel and Doceker?

    distDir: nextDistDir,
    eslint: {
        ignoreDuringBuilds: isNextValidationIgnored,
    },
    serverExternalPackages: [
        'pg',
        'better-sqlite3',
        '@prisma/studio-core',
        '@napi-rs/canvas',
        'playwright',
        'playwright-core',
    ],
    typescript: {
        ignoreBuildErrors: isNextValidationIgnored,
    },

    experimental: {
        externalDir: true,

        // Note: Next.js turns its build workers off as soon as a `webpack` function is configured, and
        //       that also turns off the parallel output file tracing pass. The `webpack` function below
        //       only adds aliases, fallbacks and loaders, so the workers are asked for explicitly.
        //       Compiling each target in a separate short-lived process also releases its memory as
        //       soon as that target is done.
        webpackBuildWorker: true,

        // Note: Collecting the output file traces takes about two minutes and used to run alone between
        //       the compilation and the static generation. It now runs next to the remaining compilation
        //       and page generation - except for a build which has to save memory rather than time.
        parallelServerBuildTraces: !IS_MEMORY_CONSTRAINED_BUILD,

        ...(AGENTS_SERVER_BUILD_WORKER_COUNT ? { cpus: AGENTS_SERVER_BUILD_WORKER_COUNT } : {}),
    },

    turbopack: {
        // Note: Set this to your monorepo root (where the shared folder lives)
        root: path.join(__dirname, '..', '..'),

        resolveAlias: {
            '@': path.resolve(__dirname),
            '@common': path.resolve(__dirname, '../_common'),
            ...promptbookLocalPackageAliases,
        },
    },

    webpack(config, { isServer, nextRuntime }) {
        if (isWebpackFilesystemCacheDisabled) {
            // Versioned VPS releases build into a fresh checkout. Persisting the multi-gigabyte webpack cache there
            // adds substantial disk I/O but cannot accelerate the next release, which has a different checkout.
            config.cache = false;
        }

        config.resolve.alias = {
            ...config.resolve.alias,
            '@': path.resolve(__dirname),
            '@common': path.resolve(__dirname, '../_common'),
            ...promptbookLocalPackageAliases,
        };

        if (agentsServerNodeModulesPath) {
            config.resolve.modules = Array.from(
                new Set([...(config.resolve.modules || ['node_modules']), agentsServerNodeModulesPath]),
            );
        }

        // Exclude Node.js-only modules from client and edge bundles
        if (!isServer || nextRuntime === 'edge') {
            config.resolve.fallback = {
                ...config.resolve.fallback,
                fs: false,
                'fs/promises': false,
                path: false,
                util: false,
                net: false,
                tls: false,
                dns: false,
                child_process: false,
                // Note: The startup hooks of `instrumentation.ts` only run in the Node.js runtime, but the
                //       whole graph behind them is still compiled into the edge bundle as dead code. Agent
                //       project runtimes hash and identify processes and serve built projects over plain
                //       HTTP, so both modules have to be stubbed there just like the other Node.js-only ones.
                crypto: false,
                http: false,
                // jsdom and related dependencies that require Node.js APIs
                canvas: false,
                // Standalone VPS tenant routing uses Node middleware to read the SQLite registry.
                'better-sqlite3': false,
            };
        }

        config.module.rules.push({
            test: /\.txt$/,
            use: 'raw-loader',
        });

        config.module.rules.push({
            test: /\.yaml$/,
            use: 'raw-loader',
        });

        return config;
    },
    async headers() {
        return [
            {
                source: '/',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'max-age=0, s-maxage=1, stale-while-revalidate=59',
                    },
                    {
                        key: 'Vary',
                        value: 'Cookie',
                    },
                ],
            },
        ];
    },
};

export default withSentryConfig(nextConfig, {
    org: SENTRY_ORGANIZATION,
    project: SENTRY_PROJECT,
    silent: true,
    sourcemaps: {
        disable: !IS_SENTRY_SOURCE_MAP_UPLOAD_ENABLED,
    },
    webpack: {
        treeshake: {
            removeDebugLogging: true,
        },
    },
});

/**
 * Creates webpack/Turbopack aliases from imports like `@promptbook-local/core` to generated local sources.
 */
function createPromptbookLocalPackageAliases(): Record<string, string> {
    const packagesIndexPath = path.resolve(__dirname, '../../src/_packages');

    try {
        return Object.fromEntries(
            readdirSync(packagesIndexPath)
                .filter((filename) => filename.endsWith('.index.ts'))
                .map((filename) => [
                    `@promptbook-local/${filename.replace(/\.index\.ts$/u, '')}`,
                    path.resolve(packagesIndexPath, filename),
                ]),
        );
    } catch {
        return {};
    }
}

/**
 * Parses a positive integer worker count from the CLI build environment.
 */
function parseAgentsServerBuildWorkerCount(rawValue: string | undefined): number | undefined {
    const parsedValue = Number(rawValue);

    if (!Number.isFinite(parsedValue) || parsedValue < 1) {
        return undefined;
    }

    return Math.floor(parsedValue);
}
