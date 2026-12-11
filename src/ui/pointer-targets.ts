import { stringWidth, stripAnsi, type Style } from './ansi.js';
import type { KeyEvent, PointerInput } from './keys.js';

/** A rectangle of terminal cells, with a zero-based origin and exclusive far edges. @private terminal UI */
export type HitBox = { readonly row: number; readonly column: number; readonly width: number; readonly height: number };

/** One actionable region in a frame. Its ID identifies the action even if the frame repaints. @private terminal UI */
export type PointerTarget = HitBox & { readonly id: string; readonly activate: () => void };

/** Styles the legend and lays out its hit targets at the same time. @private terminal UI */
export type PointerLegendPainter = (legend: string, bounds: { readonly row: number; readonly column: number; readonly width: number }) => string;

/** Dispatches a click only when both events hit the same action of the same view. @private terminal UI */
export class PointerTargets {
    private frame?: { readonly view: object | string; readonly targets: readonly PointerTarget[] };
    private pressed?: { readonly view: object | string; readonly id: string; readonly row: number; readonly column: number };

    /** Replaces the hit map once its frame has been rendered. Repaints need not interrupt a click. */
    public show(view: object | string, targets: readonly PointerTarget[]): void {
        this.frame = { view, targets };
    }

    /** Drops an in-flight click, for example when a key is pressed between mouse down and up. */
    public cancel(): void {
        this.pressed = undefined;
    }

    /** The view is hidden, relinquished to a nested client, or about to resize. */
    public clear(): void {
        this.frame = undefined;
        this.cancel();
    }

    /** Handles a press or release. Wheel handling belongs to the view under the pointer. */
    public click(event: PointerInput, view?: object | string): boolean {
        if (event.action !== 'press' && event.action !== 'release') return false;
        const frame = view === undefined || view === this.frame?.view ? this.frame : undefined;
        const target = !event.modified && frame?.targets.find(({ row, column, width, height }) =>
            event.row >= row && event.row < row + height && event.column >= column && event.column < column + width);
        const pressed = this.pressed;
        this.pressed = undefined;
        if (event.action === 'press') {
            if (target && frame) this.pressed = { view: frame.view, id: target.id, row: event.row, column: event.column };
            return Boolean(target);
        }
        if (pressed && target && frame?.view === pressed.view && target.id === pressed.id && Math.abs(event.row - pressed.row) <= 1 && Math.abs(event.column - pressed.column) <= 1) {
            target.activate();
            return true;
        }
        return false;
    }
}

/** Keyboard shortcuts used as the leading label of a mouse-clickable legend item. */
function shortcut(label: string): KeyEvent | undefined {
    const key = /^(Esc|Enter|Space|Tab|Shift\+Enter\/Ctrl\+J|Ctrl\+[A-Z](?:\/Cmd\+[A-Z])?|Shift\+[A-Z]|[A-Z0-9]|\[|\])(?=\s|$)/.exec(label)?.[1]?.replace(/\/Cmd\+[A-Z]$/, '');
    if (!key) return undefined;
    switch (key) {
        case 'Esc': return { type: 'key', name: 'escape' };
        case 'Enter': return { type: 'key', name: 'enter' };
        case 'Space': return { type: 'key', name: 'space' };
        case 'Tab': return { type: 'key', name: 'tab' };
        case 'Shift+Enter/Ctrl+J': return { type: 'key', name: 'newline', shift: true };
        case 'Ctrl+B': return { type: 'key', name: 'b', ctrl: true };
        case 'Ctrl+C': return { type: 'key', name: 'c', ctrl: true };
        case 'Ctrl+G': return { type: 'key', name: 'g', ctrl: true };
        case 'Ctrl+N': return { type: 'key', name: 'n', ctrl: true };
        case 'Ctrl+O': return { type: 'key', name: 'o', ctrl: true };
        case 'Ctrl+R': return { type: 'key', name: 'r', ctrl: true };
        case 'Ctrl+S': return { type: 'key', name: 's', ctrl: true };
        case 'Ctrl+V': return { type: 'key', name: 'v', ctrl: true };
        case 'Ctrl+X': return { type: 'key', name: 'x', ctrl: true };
        default: return key.startsWith('Ctrl+') ? undefined : { type: 'text', text: key.startsWith('Shift+') ? key.at(-1)! : key.toLowerCase() };
    }
}

/**
 * Marks visible shortcut labels in an authored keyboard legend. Positions are measured in display cells, not
 * characters or ANSI bytes. An item clipped by the end-of-line ellipsis doesn't become an invisible button.
 * @private terminal UI
 */
export function pointerLegend(
    legend: string,
    bounds: { readonly row: number; readonly column: number; readonly width: number },
    style: Style,
    targets: PointerTarget[],
    onKey: (event: KeyEvent) => void,
    separator = ' · ',
): string {
    const { row, width } = bounds;
    let column = bounds.column;
    const limit = column + stringWidth(legend) > width ? width - 1 : width;
    return legend.split(separator).map((part, index) => {
        const plain = stripAnsi(part);
        const label = plain.trim();
        const event = shortcut(label);
        const start = column + stringWidth(plain.slice(0, plain.length - plain.trimStart().length));
        const length = stringWidth(label);
        column += stringWidth(part + separator);
        if (!event || start + length > limit) return part;
        targets.push({ row, column: start, height: 1, width: length, id: `key:${index}:${label}`, activate: () => onKey(event) });
        return style.underline(part);
    }).join(separator);
}
