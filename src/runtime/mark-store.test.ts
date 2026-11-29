import { describe, expect, test } from "vitest";
import { fakeCore } from "../../test/support/terminal-core.ts";
import { MAX_MARKS, MarkStore } from "./mark-store.ts";

const WHOLE = { scrolled: 0, top: 0, bottom: 100 };

function screen(rows = 10) {
	const t = fakeCore(
		Array.from({ length: rows }, () => ({ text: "" })),
		{ cols: 20 },
	);
	let changes = 0;
	const marks = new MarkStore(() => changes++);
	return { ...t, marks, changes: () => changes };
}

describe("a line mark", () => {
	test("runs from where its line was typed to the cursor while its command runs, and to where it ended after", () => {
		const t = screen();
		t.cursorAt(2, 2);
		const mark = t.marks.begin(t.core, "bar");
		if (!mark) throw new Error("no mark");
		expect(t.marks.open()).toBe(mark);
		t.cursorAt(5, 0);
		expect(t.marks.span(mark, t.core)).toEqual({ from: { row: 2, col: 2 }, end: { row: 5, col: 0 }, truncated: false });
		t.marks.close(mark, t.core);
		t.cursorAt(8, 0);
		expect(t.marks.span(mark, t.core)?.end).toEqual({ row: 5, col: 0 });
		expect(t.marks.open()).toBeUndefined();
		expect(t.changes()).toBe(2);
	});

	test("shows on the rows of its line and output, not on the row its end is at the start of", () => {
		const t = screen();
		t.cursorAt(2, 0);
		const mark = t.marks.begin(t.core, "agent");
		t.cursorAt(5, 0);
		if (mark) t.marks.close(mark, t.core);
		expect(t.marks.visible(t.core, WHOLE)).toEqual([{ fromRow: 2, toRow: 4, source: "agent" }]);
	});

	test("is clipped to what the terminal shows, and not shown when it is all out of view", () => {
		const t = screen();
		t.cursorAt(2, 0);
		const mark = t.marks.begin(t.core, "bar");
		t.cursorAt(6, 3);
		if (mark) t.marks.close(mark, t.core);
		expect(t.marks.visible(t.core, { scrolled: 3.5, top: -0.25, bottom: 2 })).toEqual([
			{ fromRow: -0.25, toRow: 1, source: "bar" },
		]);
		expect(t.marks.visible(t.core, { scrolled: 8, top: 0, bottom: 2 })).toEqual([]);
	});

	test("whose start has left the scrollback covers every row up to its end", () => {
		const t = screen();
		t.cursorAt(1, 0);
		const mark = t.marks.begin(t.core, "bar");
		if (!mark) throw new Error("no mark");
		t.tracked.lose(mark.from);
		t.cursorAt(4, 0);
		// Its row has not been dropped from the oldest end, so a reset lost the start, and no rows are the command's.
		expect(t.marks.span(mark, t.core)).toBeNull();
		t.discard(2);
		expect(t.marks.span(mark, t.core)).toEqual({ from: { row: 0, col: 0 }, end: { row: 4, col: 0 }, truncated: true });
	});

	test("is forgotten, and its positions given back, once its rows have all gone", () => {
		const t = screen();
		const mark = t.marks.begin(t.core, "bar");
		if (!mark) throw new Error("no mark");
		t.marks.close(mark, t.core);
		if (mark.to) t.tracked.lose(mark.to);
		expect(t.marks.visible(t.core, WHOLE)).toEqual([]);
		expect(t.marks.has(mark)).toBe(false);
		expect(t.tracked.disposed.has(mark.from)).toBe(true);
	});

	test("is not made when the core tracks no more positions, and one that cannot end is forgotten", () => {
		const t = screen();
		t.trackNoMore(1);
		const mark = t.marks.begin(t.core, "bar");
		if (!mark) throw new Error("no mark");
		t.marks.close(mark, t.core);
		expect(t.marks.has(mark)).toBe(false);
		expect(t.marks.begin(t.core, "bar")).toBeNull();
	});
});

describe("the marks of a screen", () => {
	test(`are at most ${MAX_MARKS}: a new one pushes out the oldest`, () => {
		const t = screen();
		const made = Array.from({ length: MAX_MARKS + 1 }, () => t.marks.begin(t.core, "bar"));
		expect(made.map((mark) => mark !== null && t.marks.has(mark))).toEqual([
			false,
			...Array.from({ length: MAX_MARKS }, () => true),
		]);
	});

	test("are all forgotten at once, with their positions given back", () => {
		const t = screen();
		const mark = t.marks.begin(t.core, "bar");
		t.marks.clear();
		expect(mark && t.marks.has(mark)).toBe(false);
		expect(t.tracked.disposed.size).toBe(1);
	});
});
