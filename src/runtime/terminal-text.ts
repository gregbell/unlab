// What a terminal holds, as text: rows read back as lines, a soft-wrapped line
// being one line, and what a command printed below the line that was typed.
// It reads a terminal core and nothing else, so it runs without a page.

import type { TerminalCore, TerminalPosition } from "@wterm/dom";

/** As much of a terminal core as its text is read from. */
export type TextCore = Pick<
	TerminalCore,
	| "getCols"
	| "getRows"
	| "getCell"
	| "getRowMetadata"
	| "getCursor"
	| "getScrollbackCount"
	| "getScrollbackDiscardedCount"
	| "getScrollbackCell"
	| "getScrollbackLineLen"
	| "getScrollbackRowMetadata"
>;

/** What a command printed, as far as the terminal still holds it. */
export interface Printed {
	readonly text: string;
	/** The output's start has left the scrollback, so `text` is its end. */
	readonly truncated: boolean;
}

/** Where a command's rows begin and end. `truncated` when the beginning has left the scrollback. */
export interface Span {
	readonly from: TerminalPosition;
	readonly end: TerminalPosition;
	readonly truncated: boolean;
}

export const NOTHING: Printed = Object.freeze({ text: "", truncated: false });

/** The cursor, with its row counted from the oldest row the core still holds. */
export function cursorPosition(core: TextCore): TerminalPosition {
	const cursor = core.getCursor();
	return { row: core.getScrollbackCount() + cursor.row, col: cursor.col };
}

/** How many rows the terminal has ever dropped from the oldest end. */
export function discarded(core: TextCore): number {
	return core.getScrollbackDiscardedCount?.() ?? 0;
}

/** One retained row as text. Row zero is the oldest the core still holds. */
function readRow(core: TextCore, row: number, history: number, limit: number) {
	const inHistory = row < history;
	const offset = history - row - 1;
	const meta = inHistory ? core.getScrollbackRowMetadata?.(offset) : core.getRowMetadata?.(row - history);
	const cols = Math.min(limit, inHistory ? core.getScrollbackLineLen(offset) : core.getCols());
	let text = "";
	for (let col = 0; col < cols; col++) {
		const cell = inHistory ? core.getScrollbackCell(offset, col) : core.getCell(row - history, col);
		if (cell.width === 0 || cell.spacerHead) continue;
		text += cell.chars ?? String.fromCodePoint(cell.char || 32);
	}
	const wraps = meta?.wrapsToNext ?? false;
	// The padding of a hard line end is not text; the spaces of a wrapped row are.
	return { text: wraps ? text : text.trimEnd(), wraps, continues: meta?.continuesPrevious ?? false };
}

/** Rows [from, to) as lines, a soft-wrapped line being one line. The last row is read up to `lastCols`. */
export function linesOf(core: TextCore, from: number, to: number, lastCols = Number.POSITIVE_INFINITY): string[] {
	const history = core.getScrollbackCount();
	const lines: string[] = [];
	let wrapped = false;
	for (let row = Math.max(0, from); row < to; row++) {
		const r = readRow(core, row, history, row === to - 1 ? lastCols : Number.POSITIVE_INFINITY);
		if (wrapped && r.continues && lines.length) lines[lines.length - 1] += r.text;
		else lines.push(r.text);
		wrapped = r.wraps;
	}
	return lines;
}

/**
 * How many of `lines` are the echo of the typed line. readline lets the
 * terminal wrap, which reads back as one line, but busybox's line editor ends
 * each full row with a line feed, so its echo can be several. Spaces are left
 * out of the comparison: those at the end of a row do not read back. An echo
 * that does not add up to the line, such as one the shell redrew, is taken to
 * be the first.
 */
export function echoedLines(lines: readonly string[], prompt: string, typed: string): number {
	const solid = (s: string) => s.replace(/\s+/g, "");
	const whole = solid(typed);
	const before = solid(prompt);
	let echo = "";
	for (let i = 0; i < lines.length; i++) {
		const text = solid(lines[i]);
		echo += i === 0 && text.startsWith(before) ? text.slice(before.length) : text;
		if (echo === whole) return i + 1;
		if (!whole.startsWith(echo)) break;
	}
	return 1;
}

/** The rows of a command that `typed` was the line of, without its echo. An end at column 0 is the row after the last. */
export function printed(core: TextCore, { from, end, truncated }: Span, typed: string): Printed {
	const lines = end.col === 0 ? linesOf(core, from.row, end.row) : linesOf(core, from.row, end.row + 1, end.col);
	if (truncated) return { text: lines.join("\n"), truncated };
	const prompt = linesOf(core, from.row, from.row + 1, from.col)[0] ?? "";
	return { text: lines.slice(echoedLines(lines, prompt, typed)).join("\n"), truncated };
}

/** The last n lines of text, blank rows at the bottom left out. A soft-wrapped line is one line. */
export function lastLines(core: TextCore, n: number): string {
	if (n <= 0) return "";
	const history = core.getScrollbackCount();
	let row = history + core.getRows() - 1;
	while (row >= 0 && readRow(core, row, history, Number.POSITIVE_INFINITY).text === "") row--;
	const lines: string[] = [];
	let line = "";
	let open = false;
	for (; row >= 0 && lines.length < n; row--) {
		const r = readRow(core, row, history, Number.POSITIVE_INFINITY);
		line = r.text + line;
		open = r.continues;
		if (!open) {
			lines.unshift(line);
			line = "";
		}
	}
	if (open && lines.length < n) lines.unshift(line);
	return lines.join("\n");
}

/** Everything the terminal still holds, scrollback first, blank rows at the bottom left out. */
export function readText(core: TextCore): string {
	const lines = linesOf(core, 0, core.getScrollbackCount() + core.getRows());
	while (lines.length && lines[lines.length - 1] === "") lines.pop();
	return lines.join("\n");
}
