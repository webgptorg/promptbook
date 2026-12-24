import encodeQR from 'qr';
import type { SetupLinkOutcome } from '../app/connection.js';
import { EXIT, PtbkError } from '../common/errors.js';
import { pathExists } from '../common/fs.js';
import { onboardingTarget, publishedByOnboarding, readOnboarding } from '../onboarding/draft.js';
import type { Project } from '../project/workspace.js';
import { lookupService } from '../service/control.js';
import { writeProjectDashboardShortcut } from './project-dashboard-shortcut.js';
import type { OwnerSetupProgress } from '../onboarding/session.js';
import { openInBrowser } from '../common/open-url.js';
import { matchingEngineFingerprint, renderEngineFingerprint } from '../ui/engine-fingerprint.js';
import { renderPanel } from '../ui/panels.js';
import type { CommandContext } from './context.js';
import { flag } from './context.js';

/** A setup secret may open a browser only on the same local desktop. @private owner setup */
export function localSetupBrowser(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): boolean {
    if (env.PTBK_NO_OPEN === '1' || env.PTBK_LOGIN_LOCATION === 'remote' || env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) return false;
    return platform === 'win32' || platform === 'darwin' || (platform === 'linux' && Boolean(env.DISPLAY || env.WAYLAND_DISPLAY));
}

/**
 * Shows the owner secret only on the requesting terminal. This never uses an engine logger or a dashboard snapshot.
 * Browser launch failure leaves the printable link usable. While the pairing tab holds the handoff (ADR 0023), it opens
 * the setup page itself, so a second page here would only race it.
 * @private owner setup
 */
export async function showOwnerSetup(context: CommandContext, setup: Extract<SetupLinkOutcome, { kind: 'issued' }>, reset = false): Promise<void> {
    const { terminal } = context;
    if (!terminal.interactive) return;
    const { style } = terminal;
    terminal.write(`\nThis one-time setup link expires at ${new Date(setup.expiresAt).toLocaleTimeString()}. Whoever uses it first becomes the owner.\n`);
    if (setup.handoff) terminal.write('Continue in the Promptbook App tab where you copied the install command. If you closed that tab, use the fallback link below.\n');
    const fingerprint = terminal.pretty ? matchingEngineFingerprint(setup) : undefined;
    if (fingerprint) {
        terminal.write(`Before creating the passkey, compare the fingerprint with the App dashboard.\nEngine ID: ${setup.engineId}\n${renderEngineFingerprint(fingerprint, terminal, terminal.columns()).join('\n')}\n`);
    } else {
        terminal.write(`Before creating the passkey, check engine ${setup.engineId} and fingerprint ${setup.fingerprint}.\n`);
    }
    if (!setup.handoff && flag(context, 'open') !== false && localSetupBrowser(context.env) && !await openInBrowser(setup.url, context.env)) {
        terminal.write('Could not launch the browser automatically.\n');
    }

    const title = reset ? 'Owner reset: set up access again' : 'Finish setup in your browser';
    const instruction = 'Scan the QR code or open the link below.';
    const qr = encodeQR(setup.url, 'ascii', { border: 4 }).trimEnd().split('\n');
    const width = Math.max(instruction.length, ...qr.map((row) => row.length)) + 4;
    const lines = [instruction, '', ...qr];
    const block = terminal.columns() >= width
        ? renderPanel({ title, lines, width, tone: 'accent', unicode: terminal.unicode, style })
        : [style.bold(title), ...lines];
    // Keep the entire URL on its own line so the panel cannot shorten it or interfere with terminal link detection.
    terminal.write(`\n${block.join('\n')}\n${style.bold(style.accent(setup.url))}\n`);
}

/**
 * Follow the private control socket through the browser handoff. A setup link is an expiring capability,
 * not a status query: never replace it on each poll, or the user's in-progress passkey ceremony would fail.
 * @private owner setup
 */
export async function waitForOwnerSetup(
    context: CommandContext,
    operations: {
        readonly progress: () => Promise<OwnerSetupProgress>;
        readonly issue: () => Promise<SetupLinkOutcome>;
        readonly now?: () => number;
        readonly pause?: () => Promise<void>;
    },
): Promise<void> {
    const { terminal } = context;
    const now = operations.now ?? Date.now;
    const pause = operations.pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 2000)));
    let expiresAt: number | undefined;
    let displayed = false;
    let waitingForBrowser = false;
    let missing = '';
    terminal.write('Waiting for browser setup. Keep this terminal open; the setup link and QR code renew automatically. Ctrl+C leaves the saved initialization running.\n');
    for (;;) {
        const progress = await operations.progress();
        if (progress === 'ready') {
            terminal.write('Owner passkey is registered and the project setup is open in the browser. Continue there.\n');
            return;
        }
        if (progress === 'waiting-for-browser') {
            if (!waitingForBrowser) terminal.write('Owner passkey registered. Continue to About your project in the browser.\n');
            waitingForBrowser = true;
            expiresAt = undefined;
            missing = '';
        } else {
            waitingForBrowser = false;
            if (expiresAt === undefined || now() >= expiresAt) {
                const outcome = await operations.issue();
                if (outcome.kind === 'issued') {
                    if (displayed) terminal.write('\nPrevious setup link expired. Use the refreshed QR code or link below.\n');
                    // Do not open a new tab every half hour. The newest link remains in this terminal.
                    await showOwnerSetup(displayed ? { ...context, options: { ...context.options, open: false } } : context, outcome);
                    displayed = true;
                    expiresAt = Date.parse(outcome.expiresAt);
                    missing = '';
                } else if (outcome.kind === 'not-ready' && missing !== outcome.missing) {
                    missing = outcome.missing;
                    terminal.write(`Waiting: ${missing}\n`);
                }
                // owner-exists can race the status read. The next poll confirms the browser milestone.
            }
        }
        await pause();
    }
}

/**
 * The browser wizard opens long before its folder is known. Follow the durable initialization receipt until the
 * ordinary project is published and its daemon launched, without requiring the staging IPC connection to survive
 * the handoff. Closing this read-only client leaves the draft and background service alone.
 * @private owner setup
 */
export async function waitForProjectInitialization(context: CommandContext, staging: Project, operations: {
    readonly pause?: () => Promise<void>;
    readonly isStopped?: () => Promise<boolean>;
} = {}): Promise<number> {
    const pause = operations.pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 2000)));
    const isStopped = operations.isStopped ?? (async () => (await lookupService(staging)).state === 'stopped');
    const resume = `ptbk onboarding --id ${staging.name}`;
    const { terminal } = context;
    terminal.write('Waiting for project creation in the browser. Ctrl+C leaves the saved initialization running.\n');
    for (;;) {
        let draft = await readOnboarding(staging);
        if (draft && draft.step !== 'done' && !draft.deferred && await isStopped()) {
            // The staging service exits after recording completion. It may have finished between our two reads.
            draft = await readOnboarding(staging);
            if (draft && draft.step !== 'done' && !draft.deferred) {
                throw new PtbkError('The project initialization service stopped before finishing.', { kind: 'incomplete', next: [`Resume the saved initialization with ${resume}.`] });
            }
        }
        if (!draft) throw new PtbkError('The saved project initialization is no longer available.', { kind: 'not-found' });
        if (draft.step === 'done') {
            const project = draft.folder && onboardingTarget(staging, draft.folder);
            if (!project || !(await publishedByOnboarding(project, draft.engineId)) || !(await pathExists(project.configPath))) {
                throw new PtbkError('The initialized project folder is no longer available.', { kind: 'not-found' });
            }
            writeProjectDashboardShortcut(context, project.root);
            return EXIT.success;
        }
        if (draft.deferred) {
            terminal.write(`Initialization saved. Resume with ${resume}.\n`);
            return EXIT.success;
        }
        await pause();
    }
}
