import type { NextConfig } from 'next';
import path from 'path';

/**
 * Map of next config.
 */
const nextConfig: NextConfig = {
    experimental: {
        externalDir: true,
    },

    turbopack: {
        // Note: Set this to your monorepo root (where the shared folder lives)
        root: path.join(__dirname, '..', '..'),

        resolveAlias: {
            '@': path.resolve(__dirname),
            '@common': path.resolve(__dirname, '../common'),
            '@promptbook-local': path.resolve(__dirname, '../../src/_packages'),
        },
    },

    webpack(config, { isServer }) {
        // [😷] Playground imports local sources directly, bypassing the published packages' browser stubs.
        // Markdown uses the real browser DOM on the client and still needs jsdom for server rendering.
        if (!isServer) {
            config.resolve.alias = { ...config.resolve.alias, 'jsdom$': false };
        }
        return config;
    },
};

export default nextConfig;
