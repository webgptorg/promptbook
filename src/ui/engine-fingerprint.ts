import { deriveEngineFingerprint, isEngineId, type EngineFingerprint } from '../app/identity.js';
import type { TerminalProfile } from './terminal.js';

/**
 * ANSI 256-color counterparts of the App's six TrustMark colors in order: cyan, mint, blue, amber, red, graphite.
 * The colors follow the cell positions, not the digest.
 */
const FINGERPRINT_COLORS = [80, 79, 153, 221, 217, 252] as const;

/**
 * Recovers the grid from a status or setup reply's engine ID without mixing it with a different reported code.
 * Old or incomplete replies can still show their text code on its own.
 * @private terminal engine fingerprint
 */
export function matchingEngineFingerprint(source: { readonly engineId?: string; readonly fingerprint?: string }): EngineFingerprint | undefined {
    if (!isEngineId(source.engineId) || !source.fingerprint) return undefined;
    const fingerprint = deriveEngineFingerprint(source.engineId);
    return fingerprint.formatted === source.fingerprint ? fingerprint : undefined;
}

/**
 * Splits the readable code only between its groups if it does not fit on one line.
 */
function codeLines(code: string, width: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const group of code.split(/(?<=-)/u)) {
        if (line && line.length + group.length > width) {
            lines.push(line);
            line = '';
        }
        line += group;
    }
    return [...lines, line];
}

/**
 * Renders the dashboard's 5×5 cell layout and formatted code. The shapes remain comparable without color,
 * and an older Windows console can draw the same pattern using ASCII. Only the web UI draws the SVG seal.
 * @private terminal engine fingerprint
 */
export function renderEngineFingerprint(fingerprint: EngineFingerprint, terminal: Pick<TerminalProfile, 'style' | 'unicode'>, width: number): string[] {
    const { style, unicode } = terminal;
    const rows = fingerprint.cells.map((row, y) => row.map((filled, x) => {
        if (!filled) return ' ';
        // Same positional palette index as app/packages/ui/src/components/trust-mark/fingerprint.ts.
        const mirrored = Math.min(x, row.length - 1 - x);
        const color = FINGERPRINT_COLORS[(y + mirrored) % FINGERPRINT_COLORS.length]!;
        return style.color256(color, unicode ? '■' : '#');
    }).join(' '));
    const gridWidth = fingerprint.cells.length * 2 - 1;
    const code = fingerprint.formatted;
    if (gridWidth + 2 + code.length <= width) {
        return rows.map((row, index) => index === Math.floor(rows.length / 2) ? `${row}  ${style.bold(code)}` : row);
    }
    return [...codeLines(code, width).map(style.bold), ...rows];
}
