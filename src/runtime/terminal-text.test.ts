import { describe, expect, test } from "vitest";
import { fakeCore } from "../../test/support/terminal-core.ts";
import { echoedLines, lastLines, linesOf, printed, readText } from "./terminal-text.ts";

describe("a terminal's rows as lines", () => {
	test("join a row that wraps to the one it runs on into, and leave off the padding of a line's end", () => {
		const { core } = fakeCore([{ text: "abcd", wraps: true }, { text: "ef  " }, { text: "gh   " }], { cols: 4 });
		expect(linesOf(core, 0, 3)).toEqual(["abcdef", "gh"]);
	});

	test("read the scrollback and the screen as one, oldest first", () => {
		const { core } = fakeCore([{ text: "one" }, { text: "two" }, { text: "three" }], { cols: 8, scrollback: 2 });
		expect(readText(core)).toBe("one\ntwo\nthree");
		expect(linesOf(core, 1, 3)).toEqual(["two", "three"]);
	});

	test("read the last row only up to the column given", () => {
		const { core } = fakeCore([{ text: "$ ls" }], { cols: 8 });
		expect(linesOf(core, 0, 1, 2)).toEqual(["$"]);
	});

	test("end their text before the blank rows at the bottom", () => {
		const { core } = fakeCore([{ text: "a" }, { text: "b" }, { text: "" }, { text: "" }], { cols: 4 });
		expect(readText(core)).toBe("a\nb");
		expect(lastLines(core, 1)).toBe("b");
		expect(lastLines(core, 5)).toBe("a\nb");
		expect(lastLines(core, 0)).toBe("");
	});

	test("count a soft-wrapped line once among the last lines", () => {
		const { core } = fakeCore([{ text: "x" }, { text: "abcd", wraps: true }, { text: "ef" }], { cols: 4 });
		expect(lastLines(core, 1)).toBe("abcdef");
		expect(lastLines(core, 2)).toBe("x\nabcdef");
	});
});

describe("the echo of a typed line", () => {
	test("is the first line after the prompt when the line fits", () => {
		expect(echoedLines(["$ echo hi", "hi"], "$ ", "echo hi")).toBe(1);
	});

	test("is every row of it when a line editor ends each full row with a line feed", () => {
		expect(echoedLines(["$ echo aaaa", "aaaa bbb", "out"], "$ ", "echo aaaaaaaa bbb")).toBe(2);
	});

	test("is taken to be the first line when it does not add up to the line, as when the shell redrew it", () => {
		expect(echoedLines(["$ ech", "something else"], "$ ", "echo hi")).toBe(1);
	});
});

describe("what a command printed", () => {
	const { core } = fakeCore([{ text: "$ ls" }, { text: "a  b" }, { text: "c" }, { text: "$ " }], { cols: 8 });

	test("is its rows without the echoed line, to the row before an end at column 0", () => {
		expect(printed(core, { from: { row: 0, col: 2 }, end: { row: 3, col: 0 }, truncated: false }, "ls")).toEqual({
			text: "a  b\nc",
			truncated: false,
		});
	});

	test("is read up to an end within a row", () => {
		expect(printed(core, { from: { row: 0, col: 2 }, end: { row: 2, col: 1 }, truncated: false }, "ls").text).toBe(
			"a  b\nc",
		);
	});

	test("keeps every row it has when its start has left the scrollback, echo and all", () => {
		expect(printed(core, { from: { row: 0, col: 0 }, end: { row: 2, col: 1 }, truncated: true }, "ls")).toEqual({
			text: "$ ls\na  b\nc",
			truncated: true,
		});
	});
});
