// Line marks ("who typed a line"): pairs of positions the terminal core tracks
// through scrolling and reflow, from where a line was typed to where its
// command's output ended. The store keeps them, forgets those whose rows have
// left the scrollback, and says where the ones on screen are.

import type { TerminalCore, TrackedTerminalPosition } from "@wterm/dom";
import { cursorPosition, discarded, type Span, type TextCore } from "./terminal-text.ts";

export type MarkSource = "bar" | "agent";

/**
 * A mark as the gutter draws it. Rows count from the terminal's first visible
 * row and are inclusive: with the body's top padding P and row height H, the
 * rule runs from `P + fromRow * H` for `(toRow - fromRow + 1) * H`. They are
 * fractional while the terminal is scrolled between rows, and clipped to what
 * the terminal shows.
 */
export interface VisibleMark {
	readonly fromRow: number;
	readonly toRow: number;
	readonly source: MarkSource;
}

/** What of the terminal shows, in rows from the first visible one: fractional while scrolled between rows. */
export interface View {
	/** Rows scrolled past. */
	readonly scrolled: number;
	/** The first row that shows, which can be above the first visible one by the body's padding. */
	readonly top: number;
	/** The row below the last that shows. */
	readonly bottom: number;
}

/** As much of a terminal core as a mark is kept on. */
export type MarkCore = TextCore & Required<Pick<TerminalCore, "trackPosition">>;

export interface Mark {
	readonly source: MarkSource;
	readonly from: TrackedTerminalPosition;
	/** `from`'s row counted from the terminal's first ever, not the oldest it still holds. */
	readonly line: number;
	/** Where the command's output ended. Null while the command runs. */
	to: TrackedTerminalPosition | null;
}

/** The core tracks 63 positions per terminal. A mark takes two, and wterm's own selection needs some. */
export const MAX_MARKS = 24;

export class MarkStore {
	readonly #marks: Mark[] = [];
	readonly #changed: () => void;

	/** `changed` hears that what `visible` returns may be different. */
	constructor(changed: () => void) {
		this.#changed = changed;
	}

	/** A mark at the cursor, or null when the core tracks no more positions. Marks that are gone make room first. */
	begin(core: MarkCore, source: MarkSource): Mark | null {
		for (const mark of [...this.#marks]) if (!this.span(mark, core)) this.#drop(mark);
		while (this.#marks.length >= MAX_MARKS) this.#drop(this.#marks[0]);
		const cursor = cursorPosition(core);
		const from = core.trackPosition(cursor);
		if (!from) return null;
		const mark: Mark = { source, from, line: discarded(core) + cursor.row, to: null };
		this.#marks.push(mark);
		this.#changed();
		return mark;
	}

	/** Whether the store still keeps it. */
	has(mark: Mark): boolean {
		return this.#marks.includes(mark);
	}

	/** The oldest mark whose command still runs. */
	open(): Mark | undefined {
		return this.#marks.find((m) => m.to === null);
	}

	/** Ends the mark at the cursor, unless it has ended. One that cannot be tracked there is forgotten. */
	close(mark: Mark, core: MarkCore): void {
		if (mark.to) return;
		mark.to = core.trackPosition(cursorPosition(core));
		if (!mark.to) this.#drop(mark);
		this.#changed();
	}

	/**
	 * Both ends of a mark, or null once its end has left the scrollback. An
	 * open mark ends at the cursor. With only the start gone, every row up to
	 * the end is the command's. A start can also be lost to a reset or a
	 * full-screen program, and then nothing says which rows those are.
	 */
	span(mark: Mark, core: TextCore): Span | null {
		const from = mark.from.resolve();
		const end = mark.to ? mark.to.resolve() : cursorPosition(core);
		if (!end) return null;
		if (from) return { from, end, truncated: false };
		return discarded(core) > mark.line ? { from: { row: 0, col: 0 }, end, truncated: true } : null;
	}

	/** The marks that show, clipped to the view. Marks whose rows have all left the scrollback are forgotten. */
	visible(core: TextCore, { scrolled, top, bottom }: View): VisibleMark[] {
		const shown: VisibleMark[] = [];
		for (const mark of [...this.#marks]) {
			const span = this.span(mark, core);
			if (!span) {
				this.#drop(mark);
				continue;
			}
			const last = Math.max(span.from.row, span.end.col === 0 ? span.end.row - 1 : span.end.row);
			const from = Math.max(span.from.row - scrolled, top);
			const to = Math.min(last + 1 - scrolled, bottom);
			if (to > from) shown.push({ fromRow: from, toRow: to - 1, source: mark.source });
		}
		return shown;
	}

	/** Forgets every mark, and the positions the core tracked for them. */
	clear(): void {
		for (const mark of [...this.#marks]) this.#drop(mark);
	}

	#drop(mark: Mark): void {
		mark.from.dispose();
		mark.to?.dispose();
		const i = this.#marks.indexOf(mark);
		if (i >= 0) this.#marks.splice(i, 1);
	}
}
