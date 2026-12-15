import { describe, expect, it } from "vitest";
import { createDocument, type NotebookDocument, type SourceEdit } from "./document.ts";

const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;
const notebook = (...blocks: string[]) => blocks.join("\n\n");
/** What each cell runs, by the id it has. */
const byId = (doc: NotebookDocument) => Object.fromEntries(doc.cells().map((cell) => [cell.id, cell.code]));
const ids = (doc: NotebookDocument) => doc.cells().map((cell) => cell.id);
const typing = (start: number, end: number, text: string, continues = false): SourceEdit => ({
	kind: "splice",
	range: { start, end },
	text,
	structural: false,
	continues,
});

describe("a document", () => {
	it("names every cell apart, twins included", () => {
		const doc = createDocument(notebook(fence("unlab", "ls"), fence("unlab", "ls"), fence("text", "ls")));
		expect(new Set(ids(doc)).size).toBe(3);
	});

	it("keeps the id of a command that is typed in, and of the cells below it", () => {
		const doc = createDocument(notebook(fence("unlab", "ls"), "Then.", fence("sh client", "id")));
		const [first, second] = ids(doc);
		const { start, end } = doc.cells()[0];
		expect(doc.apply(typing(start, end, fence("unlab", "ls -l")))).toBe(true);
		expect(byId(doc)).toEqual({ [first]: "ls -l", [second]: "id" });
		expect(doc.text(second)).toBe(fence("sh client", "id"));
	});

	it("keeps every id when prose above the cells grows or shrinks", () => {
		const doc = createDocument(notebook("One.", fence("unlab", "ls"), fence("unlab", "ls")));
		const before = ids(doc);
		doc.apply(typing(0, 4, "One and a half."));
		expect(ids(doc)).toEqual(before);
		doc.apply(typing(0, 15, ""));
		expect(ids(doc)).toEqual(before);
	});

	it("gives a new id to a block typed into prose and keeps the twins beside it", () => {
		const doc = createDocument(notebook("One.", fence("unlab", "ls"), fence("unlab", "ls")));
		const [first, second] = ids(doc);
		doc.apply(typing(0, 4, notebook("One.", fence("unlab", "ps"))));
		const [added, ...rest] = ids(doc);
		expect(rest).toEqual([first, second]);
		expect([first, second]).not.toContain(added);
	});

	it("drops the id of a cell that a fence typed above it swallows", () => {
		const doc = createDocument(notebook("One.", fence("unlab", "ls"), "Two.", fence("unlab", "ps")));
		const before = ids(doc);
		doc.apply(typing(0, 4, "```text"));
		const [swallower, below] = ids(doc);
		expect(doc.cells().map((cell) => cell.kind)).toEqual(["example", "run"]);
		expect(before).not.toContain(swallower);
		expect(below).toBe(before[1]);
		expect(doc.cell(before[0])).toBeUndefined();
	});

	it("gives a cell that a fence typed above it swallowed its id back when the fence is closed", () => {
		const doc = createDocument(notebook("One.", fence("unlab", "ls"), "Two.", fence("unlab", "ps")));
		const before = ids(doc);
		// The editor replaces the whole paragraph with each key.
		let length = 4;
		const seen: number[] = [];
		for (const text of ["`", "``", "```", "```text", "```text\none", "```text\none\n``", "```text\none\n```"]) {
			doc.apply(typing(0, length, text, true));
			length = text.length;
			seen.push(doc.cells().filter((cell) => before.includes(cell.id)).length);
		}
		expect(seen).toEqual([2, 2, 1, 1, 1, 1, 2]);
		expect(doc.cells().map((cell) => cell.kind)).toEqual(["example", "run", "run"]);
		expect(ids(doc).slice(1)).toEqual(before);
	});

	it("takes a swallowed cell for a new one when its text was changed meanwhile", () => {
		const doc = createDocument(notebook("One.", fence("unlab", "ls"), "Two."));
		const [swallowed] = ids(doc);
		doc.apply(typing(0, 4, "```text"));
		const at = doc.source.indexOf("ls");
		doc.apply(typing(at, at + 2, "ps"));
		doc.apply(typing(0, 7, "One."));
		expect(doc.cells().map((cell) => cell.code)).toEqual(["ps"]);
		expect(ids(doc)).not.toContain(swallowed);
	});

	it("remembers a swallowed cell through Undo", () => {
		const doc = createDocument(notebook("One.", fence("unlab", "ls"), "Two.", fence("unlab", "ps")));
		const before = ids(doc);
		doc.apply(typing(0, 4, "```text"));
		doc.apply({ kind: "delete", id: before[1] });
		doc.undo();
		doc.apply(typing(0, 7, "One."));
		expect(ids(doc)).toEqual(before);
	});

	it("gives a place to the cell known to be there, not to one that was removed from it", () => {
		const twin = fence("unlab", "ls");
		const lead = `Go.\n\n${twin}\n\n`;
		const doc = createDocument(`${lead}Go.\n\n${twin}`);
		const [, lower] = ids(doc);
		doc.apply(typing(0, lead.length, ""));
		expect(ids(doc)).toEqual([lower]);
	});

	it("names nothing by its place in the list when a moved block swallows the cell it passed", () => {
		const source = notebook(fence("unlab", "one"), fence("unlab", "two"), "```text\nnever closed");
		const doc = createDocument(source);
		const before = ids(doc);
		doc.apply({ kind: "move", id: before[1], by: 1 });
		expect(doc.cells().map((cell) => cell.kind)).toEqual(["run", "example"]);
		expect(ids(doc)[0]).toBe(before[0]);
		expect(before).not.toContain(ids(doc)[1]);
		doc.undo();
		expect(ids(doc)).toEqual(before);
	});

	it("moves ids with their cells", () => {
		const doc = createDocument(
			notebook(fence("unlab", "one"), "Between.", fence("unlab", "two"), fence("unlab", "three")),
		);
		const [one, two, three] = ids(doc);
		expect(doc.apply({ kind: "move", id: one, by: 1 })).toBe(true);
		expect(ids(doc)).toEqual([two, one, three]);
		expect(byId(doc)).toEqual({ [one]: "one", [two]: "two", [three]: "three" });
		expect(doc.source).toBe(
			notebook(fence("unlab", "two"), "Between.", fence("unlab", "one"), fence("unlab", "three")),
		);
		expect(doc.apply({ kind: "move", id: three, by: -1 })).toBe(true);
		expect(ids(doc)).toEqual([two, three, one]);
	});

	it("tells twins apart when one moves past the other", () => {
		const doc = createDocument(notebook(fence("unlab", "ls"), fence("unlab", "ls")));
		const [upper, lower] = ids(doc);
		const { source } = doc;
		expect(doc.apply({ kind: "move", id: upper, by: 1 })).toBe(true);
		expect(doc.source).toBe(source);
		expect(ids(doc)).toEqual([lower, upper]);
	});

	it("leaves a cell with no neighbor where it is", () => {
		const doc = createDocument(notebook(fence("unlab", "one"), fence("unlab", "two")));
		const [one, two] = ids(doc);
		expect(doc.apply({ kind: "move", id: one, by: -1 })).toBe(false);
		expect(doc.apply({ kind: "move", id: two, by: 1 })).toBe(false);
		expect(doc.revision).toBe(0);
		expect(doc.undo()).toBe(false);
	});

	it("gives a copy its own id, below the cell it copies", () => {
		const doc = createDocument(notebook(fence("unlab", "one"), fence("unlab", "two")));
		const [one, two] = ids(doc);
		doc.apply({ kind: "duplicate", id: one });
		const [first, copy, last] = ids(doc);
		expect([first, last]).toEqual([one, two]);
		expect([one, two]).not.toContain(copy);
		expect(doc.cell(copy)?.code).toBe("one");
	});

	it("forgets a deleted cell and gives it back, with its id, on Undo", () => {
		const doc = createDocument(notebook(fence("unlab", "one"), fence("unlab", "two"), fence("unlab", "three")));
		const before = ids(doc);
		const { source } = doc;
		doc.apply({ kind: "delete", id: before[1] });
		expect(ids(doc)).toEqual([before[0], before[2]]);
		expect(doc.cell(before[1])).toBeUndefined();
		expect(doc.undo()).toBe(true);
		expect(doc.source).toBe(source);
		expect(ids(doc)).toEqual(before);
	});

	it("takes back typing that went on in one area as one step", () => {
		const doc = createDocument("One.");
		doc.apply(typing(4, 4, " T"));
		doc.apply(typing(6, 6, "w", true));
		doc.apply(typing(7, 7, "o", true));
		doc.apply(typing(0, 0, "# ", false));
		expect(doc.source).toBe("# One. Two");
		doc.undo();
		expect(doc.source).toBe("One. Two");
		doc.undo();
		expect(doc.source).toBe("One.");
		expect(doc.undo()).toBe(false);
	});

	it("counts every change and tells its listeners which ones redraw the blocks", () => {
		const doc = createDocument(notebook(fence("unlab", "one"), fence("unlab", "two")));
		const heard: boolean[] = [];
		const stop = doc.subscribe(({ structural }) => heard.push(structural));
		const [one] = ids(doc);
		doc.apply(typing(0, 0, "Intro.\n\n"));
		expect(doc.apply(typing(0, 6, "Intro."))).toBe(false);
		doc.apply({ kind: "move", id: one, by: 1 });
		doc.undo();
		expect(heard).toEqual([false, true, true]);
		expect(doc.revision).toBe(3);
		stop();
		doc.undo();
		expect(heard).toHaveLength(3);
	});

	it("opens another source with new cells, nothing to undo and a later revision", () => {
		const doc = createDocument(notebook(fence("unlab", "one"), fence("unlab", "two")));
		const before = ids(doc);
		doc.apply({ kind: "delete", id: before[0] });
		let heard = 0;
		doc.subscribe(() => heard++);
		const { revision } = doc;
		doc.load("```unlab\r\nthree\r\n```");
		expect(doc.cells().map((cell) => cell.code)).toEqual(["three"]);
		expect(before).not.toContain(ids(doc)[0]);
		expect(doc.eol).toBe("\r\n");
		expect(doc.revision).toBeGreaterThan(revision);
		expect(doc.undo()).toBe(false);
		expect(heard).toBe(0);
	});

	it("keeps the line breaks it was opened with in a copy", () => {
		const doc = createDocument("```unlab\r\nls\r\n```");
		doc.apply({ kind: "duplicate", id: ids(doc)[0] });
		expect(doc.source).toBe("```unlab\r\nls\r\n```\r\n\r\n```unlab\r\nls\r\n```");
	});
});
