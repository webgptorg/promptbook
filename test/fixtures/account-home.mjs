import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

/** Supplies a temporary OS account home without using shell variables for account identity. Returns a reset hook. */
export function stubAccountHome(home) {
    const original = os.userInfo;
    const account = original();
    os.userInfo = () => ({ ...account, homedir: home });
    syncBuiltinESMExports();
    return () => {
        os.userInfo = original;
        syncBuiltinESMExports();
    };
}

/** Preload the same fixture in CLI, desktop bridge and worker child processes. */
const home = process.env.PTBK_FIXTURE_ACCOUNT_HOME;
if (home) stubAccountHome(home);

/** Child-process analogue of calling stubAccountHome directly in a test. */
export function fixtureAccountEnvironment(home, env = process.env) {
    return {
        ...env,
        PTBK_FIXTURE_ACCOUNT_HOME: home,
        NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${import.meta.url}`].filter(Boolean).join(' '),
    };
}
