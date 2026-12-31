import { parseBook } from './parse.js';

/**
 * Migrates the two retired commitment spellings, using the Book parser's exact boundaries.
 * Fenced/escaped text, chat history, unknown keywords, values and line endings are preserved.
 *
 * @private Book migrations
 */
export function migrateBookTerminology(source: string): string {
    const document = parseBook(source);
    if (document.kind !== 'agent' && document.kind !== 'task') return source;
    const lines = source.split(/(\r?\n)/);
    for (const commitment of document.commitments) {
        const index = commitment.startLine * 2;
        const keyword = commitment.written.replace(/\s+/g, ' ');
        const line = lines[index]!;
        if (document.kind === 'agent' && /^(?:(?:DELETE|CANCEL|DISCARD|REMOVE) )?TEAM$/.test(keyword)) {
            lines[index] = line.replace(/^((?:DELETE|CANCEL|DISCARD|REMOVE)\s+)?TEAM(?=\s|$)/, '$1TURN TO');
        } else if (document.kind === 'task' && (keyword === 'TASK PURPOSE SYSTEM' || (keyword === 'TASK PURPOSE' && /^system$/i.test(commitment.value)))) {
            lines[index] = line.replace(/^(TASK\s+PURPOSE\s+)system(?=\s*$)/i, '$1OPERATIONAL');
        }
    }
    return lines.join('');
}
