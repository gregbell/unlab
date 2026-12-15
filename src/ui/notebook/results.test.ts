import { describe, expect, it } from "vitest";
import type { CellId } from "./document.ts";
import type { LabId } from "./lab.ts";
import type { Settling } from "./outcome.ts";
import { type Beginning, createResultBook } from "./results.ts";

const [a, b, c] = ["a", "b", "c"] as CellId[];
const run = (start = 0): Beginning => ({ lab: "lab" as LabId, source: "```unlab\nls\n```", target: "unlab", start });
const exited = (output: string, exit = 0): Settling => ({
	kind: "shell",
	outcome: { kind: "exited", exit, output, truncated: false, generation: "1:client:7" },
});
const done = (output: string): Settling => ({ kind: "lines", outcome: { kind: "done", output } });

describe("a result book", () => {
	it("follows a run from its start to its end and tells who listens", () => {
		const book = createResultBook();
		const heard: CellId[] = [];
		book.subscribe((id) => heard.push(id));
		const handle = book.begin(a, run(5));
		expect(book.get(a)?.latest).toMatchObject({ number: 1, cell: a, execution: { kind: "preparing" }, output: "" });
		expect(book.live(a)).toBe(true);
		handle?.submitted();
		handle?.stream("one\n");
		expect(book.get(a)?.latest).toMatchObject({ execution: { kind: "running" }, output: "one\n" });
		expect(handle?.settle(exited("one\ntwo\n"), 45)).toBe(true);
		expect(book.get(a)?.latest).toMatchObject({
			execution: { kind: "passed" },
			output: "one\ntwo\n",
			generation: "1:client:7",
			start: 5,
			end: 45,
		});
		expect(book.live(a)).toBe(false);
		expect(heard).toEqual([a, a, a, a]);
	});

	it("refuses a second run of a cell that is still running", () => {
		const book = createResultBook();
		const first = book.begin(a, run());
		expect(book.begin(a, run())).toBeNull();
		expect(book.begin(b, run())).not.toBeNull();
		first?.settle(done(""), 1);
		expect(book.begin(a, run())).not.toBeNull();
		expect(book.get(a)?.latest.number).toBe(3);
	});

	it("keeps the run before the latest one, and no run before that", () => {
		const book = createResultBook();
		for (const output of ["first", "second", "third"]) book.begin(a, run())?.settle(done(output), 1);
		const result = book.get(a);
		expect(result?.latest.output).toBe("third");
		expect(result?.previous?.output).toBe("second");
		expect(result?.previous).not.toHaveProperty("previous");
	});

	it("stops a run once, by its handle or by its cell", () => {
		const book = createResultBook();
		const handle = book.begin(a, run());
		handle?.submitted();
		const heard: CellId[] = [];
		book.subscribe((id) => heard.push(id));
		book.stop(a);
		expect(handle?.signal.aborted).toBe(true);
		expect(book.get(a)?.latest.execution).toEqual({ kind: "interrupting" });
		handle?.stop();
		book.stop(a);
		book.stop(b);
		expect(heard).toEqual([a]);
		expect(handle?.settle(exited("", 130), 9)).toBe(false);
		expect(book.get(a)?.latest.execution).toEqual({ kind: "interrupted", exit: 130 });
	});

	it("ignores what a run writes after it has settled", () => {
		const book = createResultBook();
		const handle = book.begin(a, run());
		handle?.settle(exited("final"), 3);
		handle?.stream("late");
		handle?.submitted();
		handle?.stop();
		expect(handle?.settle(exited("again"), 8)).toBe(false);
		expect(book.get(a)?.latest).toMatchObject({ execution: { kind: "passed" }, output: "final", end: 3 });
	});

	it("lets a run from before a reset write nothing, and counts from one again", () => {
		const book = createResultBook();
		book.begin(a, run())?.settle(done("kept until the reset"), 1);
		const old = book.begin(b, run());
		const heard: CellId[] = [];
		book.subscribe((id) => heard.push(id));
		book.reset();
		expect(old?.signal.aborted).toBe(true);
		expect(heard).toEqual([a, b]);
		expect(book.get(a)).toBeUndefined();
		const next = book.begin(b, run());
		heard.length = 0;
		old?.stream("from the lab that is gone");
		expect(old?.settle(exited("from the lab that is gone"), 2)).toBe(false);
		expect(heard).toEqual([]);
		expect(book.get(b)?.latest).toMatchObject({ number: 1, output: "", execution: { kind: "preparing" } });
		next?.settle(done("new"), 2);
		expect(book.get(b)?.latest.output).toBe("new");
	});

	it("clears a settled result and leaves a live one", () => {
		const book = createResultBook();
		book.begin(a, run())?.settle(done("gone"), 1);
		book.begin(b, run());
		book.clear(a);
		book.clear(b);
		expect(book.get(a)).toBeUndefined();
		expect(book.live(b)).toBe(true);
	});

	it("marks as earlier every result but those above, a cell out of the document included", () => {
		const book = createResultBook();
		for (const id of [a, b, c]) book.begin(id, run())?.settle(done(""), 1);
		const heard: CellId[] = [];
		book.subscribe((id) => heard.push(id));
		book.markEarlier(new Set([a]));
		expect([a, b, c].map((id) => book.get(id)?.latest.earlierState)).toEqual([false, true, true]);
		book.markEarlier(new Set([a]));
		expect(heard).toEqual([b, c]);
		book.markEarlier(new Set());
		expect(book.get(a)?.latest.earlierState).toBe(true);
	});

	it("lets the oldest output expire when the newest needs the room", () => {
		const book = createResultBook(10);
		book.begin(a, run(1))?.settle(done("12345"), 2);
		book.begin(a, run(3))?.settle(done("abcde"), 4);
		expect(book.get(a)).toMatchObject({ latest: { output: "abcde" }, previous: { output: "12345" } });
		const heard: CellId[] = [];
		book.subscribe((id) => heard.push(id));
		book.begin(b, run(5))?.settle(done("xyz"), 6);
		expect(book.get(b)?.latest.output).toBe("xyz");
		expect(book.get(a)).toMatchObject({ latest: { output: "abcde" }, previous: { output: "Output expired" } });
		book.begin(c, run(7))?.settle(done("123456"), 8);
		expect(book.get(a)?.latest.output).toBe("Output expired");
		expect(heard).toContain(a);
	});

	it("keeps the network a run showed", () => {
		const book = createResultBook();
		const topology = { text: "client", rows: [[{ name: "client", label: "10.0.0.1", hue: 1 as const }]] };
		book.begin(a, run())?.settle(done("client"), 1, topology);
		expect(book.get(a)?.latest.topology).toBe(topology);
	});
});
