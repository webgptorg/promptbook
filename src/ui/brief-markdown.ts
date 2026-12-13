import { findAgentReferences } from '../book/references.js';
import { fit, stringWidth, stripAnsi, terminalSafe, wrap, type Style } from './ansi.js';

/**
 * One inline run of unstyled text and optional terminal decoration. Apply the decoration after wrapping,
 * so a wrapped bold/colored phrase cannot leak its style to a different line or lose text.
 */
type InlineRun = { readonly text: string; readonly paint?: (text: string) => string };

/** Visible inline Markdown: emphasis, code and passive Book references (never actions). */
function inlineRuns(source: string, style: Style): InlineRun[] {
    const runs: InlineRun[] = [];
    const append = (text: string, paint?: InlineRun['paint']): void => {
        let start = 0;
        for (const reference of findAgentReferences(text)) {
            const index = reference.raw.startsWith('{') && text[reference.index - 1] === '@' ? reference.index - 1 : reference.index;
            const end = reference.index + reference.raw.length;
            runs.push({ text: text.slice(start, index), paint }, { text: text.slice(index, end), paint: (part) => paint ? paint(style.accent(part)) : style.accent(part) });
            start = end;
        }
        runs.push({ text: text.slice(start), paint });
    };
    let start = 0;
    for (const match of source.matchAll(/\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|(?<!\w)_([^_]+)_(?!\w)/g)) {
        append(source.slice(start, match.index));
        if (match[1]) runs.push({ text: match[1], paint: style.muted });
        else if (match[2] || match[3]) append((match[2] ?? match[3])!, style.bold);
        else append((match[4] ?? match[5])!, style.italic);
        start = match.index + match[0].length;
    }
    append(source.slice(start));
    return runs.filter((run) => Boolean(run.text));
}

/** Wraps visible text first, then paints each intersection with a style run. */
function renderRuns(runs: readonly InlineRun[], width: number): string[] {
    let endsWithSpace = true;
    const clean = runs.map(({ text, paint }) => {
        const collapsed = text.replace(/\s+/g, ' ');
        const part = endsWithSpace && collapsed.startsWith(' ') ? collapsed.slice(1) : collapsed;
        if (part) endsWithSpace = part.endsWith(' ');
        return { text: part, paint };
    });
    const plain = clean.map(({ text }) => text).join('');
    let cursor = 0;
    return wrap(plain, Math.max(2, width)).map((line) => {
        const start = plain.indexOf(line, cursor);
        const end = start + line.length;
        cursor = end;
        let offset = 0;
        let styled = '';
        for (const run of clean) {
            const part = run.text.slice(Math.max(start - offset, 0), Math.max(end - offset, 0));
            styled += run.paint ? run.paint(part) : part;
            offset += run.text.length;
            if (offset >= end) break;
        }
        return styled;
    });
}

/** Cells in a simple GFM pipe table, including an escaped literal pipe. */
function cells(line: string): string[] {
    return line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

/** Renders a table with wrapped cells, keeping row boundaries even on narrow terminals. */
function table(rows: readonly string[][], style: Style, unicode: boolean, width: number): string[] {
    const separator = unicode ? ' │ ' : ' | ';
    const columnCount = rows[0]!.length;
    const available = width - (columnCount - 1) * stringWidth(separator);
    const formatted = rows.map((row) => row.map((cell) => inlineRuns(cell, style)));
    if (available < columnCount * 4) {
        return formatted.flatMap((row, i) => renderRuns(row.flatMap((cell, j) => j ? [{ text: separator }, ...cell] : cell), width).map((line) => i === 0 ? style.bold(line) : line));
    }
    const natural = Array.from({ length: columnCount }, (_, column) => ({
        column,
        width: formatted.reduce((maximum, row) => Math.max(maximum, stringWidth(row[column]!.map((run) => run.text).join(''))), 2),
    })).sort((a, b) => a.width - b.width);
    const widths: number[] = [];
    let remaining = available;
    for (const [index, cell] of natural.entries()) {
        // A short column leaves its extra room to the longer ones. Two columns also fit a wide grapheme.
        const cellWidth = Math.min(cell.width, Math.floor(remaining / (columnCount - index)));
        widths[cell.column] = cellWidth;
        remaining -= cellWidth;
    }
    return formatted.flatMap((row, i) => {
        const columns = row.map((cell, column) => renderRuns(cell, widths[column]!));
        return Array.from({ length: Math.max(...columns.map((column) => column.length)) }, (_, line) =>
            columns.map((column, j) => {
                const text = column[line] ?? '';
                return j === columns.length - 1 ? text : fit(text, widths[j]!);
            }).map((text) => i === 0 ? style.bold(text) : text).join(style.muted(separator)),
        );
    });
}

/**
 * Presents a saved project brief in the terminal's compact Markdown subset. Each list item or table row retains
 * its structure, and Book references remain visible. Stored Markdown is never changed.
 *
 * @private terminal dashboard
 */
export function renderBriefMarkdown(text: string, style: Style, unicode: boolean, width: number): string[] {
    const source = text.split(/\r?\n/).map((line) => terminalSafe(stripAnsi(line)).trim());
    const body: string[] = [];
    for (let i = 0; i < source.length; i++) {
        const line = source[i]!;
        if (!line) continue;
        const divider = cells(source[i + 1] ?? '');
        const header = cells(line);
        if (header.length >= 2 && header.length <= 12 && divider.length === header.length && divider.every((cell) => /^:?-{3,}:?$/.test(cell))) {
            const rows = [header];
            i++;
            while (source[i + 1]?.includes('|')) {
                const row = cells(source[i + 1]!);
                if (row.length !== header.length) break;
                rows.push(row);
                i++;
            }
            for (const row of table(rows, style, unicode, width)) body.push(row);
            continue;
        }
        const item = /^(?:[-+*]|(\d{1,9})[.)])\s+(.+)$/.exec(line);
        const prefix = item ? (item[1] ? item[1] + '. ' : unicode ? '• ' : '- ') : '';
        const heading = /^(#{1,6})\s+(.+)$/.exec(item ? item[2]! : line);
        const runs = inlineRuns(heading ? heading[2]! : item ? item[2]! : line, style);
        body.push(...renderRuns(runs, width - stringWidth(prefix)).map((row, index) => {
            const indented = (index === 0 ? prefix : ' '.repeat(prefix.length)) + row;
            return heading ? style.bold(indented) : indented;
        }));
    }
    return body.length ? body : [''];
}
