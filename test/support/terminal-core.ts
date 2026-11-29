import type { CellData, TerminalPosition, TrackedTerminalPosition } from "@wterm/dom";
import type { MarkCore } from "../../src/runtime/mark-store.ts";

/** One row as the core holds it: its text, and whether it runs on into the next. */
export interface Row {
	readonly text: string;
	readonly wraps?: boolean;
}

/** Which positions it has given back, and a way to have it lose one. */
export interface Tracked {
	readonly disposed: Set<TrackedTerminalPosition>;
	lose(position: TrackedTerminalPosition): void;
}

/**
 * A terminal core of plain rows, for reading text and keeping marks without a page. Rows are oldest first: the
 * first `scrollback` of them have scrolled off the top, and the rest are the screen. Row numbers, as a position has
 * them, count from the oldest row it holds.
 */
export function fakeCore(rows: readonly Row[], options: { cols: number; scrollback?: number }) {
	const { cols, scrollback = 0 } = options;
	const state = { rows: [...rows], scrollback, discarded: 0, cursor: { row: 0, col: 0 } };
	const lost = new Set<TrackedTerminalPosition>();
	const tracked: Tracked = { disposed: new Set(), lose: (p) => void lost.add(p) };
	let room = Number.POSITIVE_INFINITY;
	const cell = (row: number, col: number): CellData => ({
		char: state.rows[row]?.text.codePointAt(col) ?? 0,
		fg: 0,
		bg: 0,
		flags: 0,
		width: 1,
	});
	const meta = (row: number) => ({
		wrapsToNext: state.rows[row]?.wraps ?? false,
		continuesPrevious: state.rows[row - 1]?.wraps ?? false,
	});
	const core: MarkCore = {
		getCols: () => cols,
		getRows: () => state.rows.length - state.scrollback,
		getCell: (row, col) => cell(state.scrollback + row, col),
		getRowMetadata: (row) => meta(state.scrollback + row),
		getCursor: () => ({ ...state.cursor, visible: true }),
		getScrollbackCount: () => state.scrollback,
		getScrollbackDiscardedCount: () => state.discarded,
		getScrollbackCell: (offset, col) => cell(state.scrollback - offset - 1, col),
		getScrollbackLineLen: (offset) => state.rows[state.scrollback - offset - 1]?.text.length ?? 0,
		getScrollbackRowMetadata: (offset) => meta(state.scrollback - offset - 1),
		trackPosition(position: TerminalPosition) {
			if (room <= 0) return null;
			room--;
			const at = { ...position };
			const handle: TrackedTerminalPosition = {
				resolve: () => (lost.has(handle) || tracked.disposed.has(handle) ? null : at),
				dispose: () => void tracked.disposed.add(handle),
			};
			return handle;
		},
	};
	return {
		core,
		tracked,
		/** The cursor, by its row on the screen. */
		cursorAt(row: number, col: number) {
			state.cursor = { row, col };
		},
		/** How many more positions it will track. */
		trackNoMore(after = 0) {
			room = after;
		},
		/** How many rows it has dropped from the oldest end since it began. */
		discard(rows: number) {
			state.discarded = rows;
		},
	};
}
