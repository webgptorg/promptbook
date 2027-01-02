/** Windows variables which the release scripts read by these names. */
const WINDOWS_NAMES = ['LOCALAPPDATA', 'SystemRoot'];

/**
 * Environment of the user's shell, without what npm adds for the script it runs.
 *
 * Windows variable names are case-insensitive, but the keys of this plain copy of `process.env` are not: Git Bash passes
 * `SYSTEMROOT`, for example. The variables read by the release scripts therefore get one canonical name.
 */
export function userEnvironment(source = process.env, platform = process.platform) {
    const env = Object.fromEntries(Object.entries(source).filter(([name]) => !/^(npm_|INIT_CWD$|NODE_ENV$)/i.test(name)));
    if (platform !== 'win32') return env;
    for (const name of WINDOWS_NAMES) {
        const variants = Object.keys(env).filter((key) => key.toLowerCase() === name.toLowerCase());
        const value = env[name] || variants.map((key) => env[key]).find(Boolean);
        for (const key of variants) delete env[key];
        if (value) env[name] = value;
    }
    return env;
}

/**
 * Environment for the desktop client and its installer. The client is an Electron application, which refuses to start
 * with Node.js options it does not know (`--openssl-legacy-provider`) and runs as plain Node.js with
 * `ELECTRON_RUN_AS_NODE`. Only the started processes are affected, never the user's own settings.
 */
export function desktopEnvironment(source = process.env, platform = process.platform) {
    return Object.fromEntries(Object.entries(userEnvironment(source, platform)).filter(([name]) => !/^(NODE_OPTIONS|ELECTRON_RUN_AS_NODE)$/i.test(name)));
}
