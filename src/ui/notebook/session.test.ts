import { describe, expect, it } from "vitest";
import { createDocument } from "./document.ts";
import type { LabId, NotebookLab, ShellRequest } from "./lab.ts";
import type { ShellOutcome } from "./outcome.ts";
import { createResultBook } from "./results.ts";
import type { ReviewRequest } from "./review.ts";
import { createWorkingSession } from "./session.ts";

const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;
const exited = (exit: number, output = ""): ShellOutcome => ({
	kind: "exited",
	exit,
	output,
	truncated: false,
	generation: "1",
});
const settled = () => new Promise((resolve) => setTimeout(resolve));

/** A session over labs whose one shell answers as `shell` says. */
function stage(source: string, shell: (request: ShellRequest) => Promise<ShellOutcome> = async () => exited(0)) {
	const doc = createDocument(source);
	const book = createResultBook();
	const said: string[] = [];
	const reviews: ReviewRequest[] = [];
	const opened: { id: LabId; disposed: boolean; reserved: number }[] = [];
	const stage = {
		doc,
		book,
		said,
		reviews,
		opened,
		approve: true,
		origin: "",
		closed: 0,
		ran: [] as string[],
		/** What a lab waits for before it opens. */
		opening: Promise.resolve(),
		/** What a lab waits for before it is discarded. */
		disposing: Promise.resolve(),
	};
	const session = createWorkingSession({
		labs: {
			async open() {
				await stage.opening;
				const state = { id: `lab-${opened.length + 1}` as LabId, disposed: false, reserved: 0 };
				opened.push(state);
				// The session and the runner read only these parts of a lab for a shell cell.
				return {
					id: state.id,
					lifetime: new AbortController().signal,
					store: { state: { sessions: { "node1:console": {} } } },
					now: () => 0,
					shell(request: ShellRequest) {
						stage.ran.push(request.body);
						return shell(request);
					},
					shellGeneration: () => "1",
					reserveInput() {
						state.reserved++;
						return { release: () => state.reserved-- };
					},
					async dispose() {
						await stage.disposing;
						state.disposed = true;
					},
				} as unknown as NotebookLab;
			},
			environment: async () => ({ kernel: "", unkernel: "", images: [] }),
		},
		document: doc,
		book,
		async review(request) {
			reviews.push(request);
			return stage.approve;
		},
		events: { announce() {}, download() {} },
		attendant: { confirm: () => true, show() {} },
		origin: () => stage.origin,
		tell: (text) => said.push(text),
		saved: async () => {},
		closing: () => stage.closed++,
	});
	return { ...stage, stage, session };
}

const three = [fence("sh node1", "one"), fence("sh node1", "two"), fence("sh node1", "three")].join("\n\n");

describe("a working session", () => {
	it("reviews a document written here once, before its lab opens", async () => {
		const { session, doc, book, reviews, opened } = stage(three);
		const [one, two] = doc.cells();
		expect(session.lab).toBeUndefined();
		expect(await session.run(one)).toBe(true);
		expect(await session.run(two)).toBe(true);
		expect(reviews.map((request) => request.scope)).toEqual(["Run cell"]);
		expect(reviews[0].cells).toEqual([one]);
		expect(opened).toHaveLength(1);
		expect(session.lab?.id).toBe("lab-1");
		expect(book.get(two.id)?.latest).toMatchObject({ number: 2, lab: "lab-1", execution: { kind: "passed" } });
	});

	it("reviews every cell of a document that came from elsewhere, and runs none that is declined", async () => {
		const { session, doc, stage: state, reviews, opened, book } = stage(three);
		state.origin = "https://example.test/a.unlab.md";
		const [one, two] = doc.cells();
		await session.run(one);
		state.approve = false;
		expect(await session.run(two)).toBe(false);
		expect(reviews).toHaveLength(2);
		expect(reviews[1].origin).toBe("https://example.test/a.unlab.md");
		expect(opened).toHaveLength(1);
		expect(book.get(two.id)).toBeUndefined();
	});

	it("says a cell failed, and refuses to run one that is still running", async () => {
		const running = Promise.withResolvers<ShellOutcome>();
		const { session, doc, ran } = stage(three, () => running.promise);
		const [one] = doc.cells();
		const first = session.run(one);
		await settled();
		expect(session.activity).toEqual({ kind: "manual", runs: 1 });
		expect(await session.run(one)).toBe(false);
		running.resolve(exited(1));
		expect(await first).toBe(false);
		expect(ran).toEqual(["one"]);
		expect(session.activity).toEqual({ kind: "idle" });
	});

	it("refuses a cell whose document was edited while the lab opened", async () => {
		const { session, doc, said, ran, stage: state } = stage(three);
		const [one, two] = doc.cells();
		const opening = Promise.withResolvers<void>();
		state.opening = opening.promise;
		const run = session.run(one);
		await settled();
		doc.apply({ kind: "delete", id: two.id });
		opening.resolve();
		expect(await run).toBe(false);
		expect(said).toEqual(["Source changed. Run again."]);
		expect(ran).toEqual([]);
	});

	it("drops a run without a word when the document was edited during its review", async () => {
		const { session, doc, said, opened } = stage(three);
		const [one, two] = doc.cells();
		const run = session.run(one);
		doc.apply({ kind: "delete", id: two.id });
		expect(await run).toBe(false);
		expect(said).toEqual([]);
		expect(opened).toEqual([]);
	});

	it("runs every cell from the top after one review, with the terminals held", async () => {
		const held: number[] = [];
		const { session, reviews, said, ran, opened } = stage(three, async () => {
			held.push(opened[0].reserved);
			return exited(0);
		});
		await session.runAll({ fresh: false });
		expect(reviews.map((request) => [request.scope, request.cells.length])).toEqual([
			["Run all in the working lab", 3],
		]);
		expect(ran).toEqual(["one", "two", "three"]);
		expect(held).toEqual([1, 1, 1]);
		expect(opened[0].reserved).toBe(0);
		expect(said).toEqual([
			"Run all · 1 of 3 · sh node1 · For interactive input, stop and run the cell manually.",
			"Run all · 2 of 3 · sh node1 · For interactive input, stop and run the cell manually.",
			"Run all · 3 of 3 · sh node1 · For interactive input, stop and run the cell manually.",
			"Run all passed",
		]);
		expect(session.activity).toEqual({ kind: "idle" });
	});

	it("stops a replay at the first cell that does not pass", async () => {
		const { session, said, ran } = stage(three, async ({ body }) => exited(body === "two" ? 2 : 0));
		await session.runAll({ fresh: false });
		expect(ran).toEqual(["one", "two"]);
		expect(said.at(-1)).toBe("Stopped at line 5. Check the result below.");
	});

	it("stops a replay when the document is edited under it", async () => {
		const { session, doc, said, ran } = stage(three, async ({ body }) => {
			if (body === "one") doc.apply({ kind: "delete", id: doc.cells()[2].id });
			return exited(0);
		});
		await session.runAll({ fresh: false });
		expect(ran).toEqual(["one"]);
		expect(said.at(-1)).toBe("Source changed. Replay stopped.");
	});

	it("ends a stopped replay at once and lets the cell that was running settle", async () => {
		const running = Promise.withResolvers<ShellOutcome>();
		const { session, doc, book, said, ran } = stage(three, () => running.promise);
		const replay = session.runAll({ fresh: false });
		await settled();
		expect(session.activity).toEqual({ kind: "replay", fresh: false });
		expect(await session.run(doc.cells()[2])).toBe(false);
		session.interrupt(doc.cells()[0].id);
		await replay;
		expect(said.at(-1)).toBe("Stopped");
		expect(session.activity).toEqual({ kind: "idle" });
		expect(book.get(doc.cells()[0].id)?.latest.execution).toEqual({ kind: "interrupting" });
		running.resolve(exited(130));
		await settled();
		expect(book.get(doc.cells()[0].id)?.latest.execution).toEqual({ kind: "interrupted", exit: 130 });
		expect(ran).toEqual(["one"]);
	});

	it("discards the lab for a fresh replay, after the review and not before", async () => {
		const { session, doc, book, stage: state, opened, reviews } = stage(three);
		await session.run(doc.cells()[0]);
		state.approve = false;
		await session.runAll({ fresh: true });
		expect(opened.map((lab) => lab.disposed)).toEqual([false]);
		expect(book.get(doc.cells()[0].id)).toBeDefined();
		state.approve = true;
		await session.runAll({ fresh: true });
		expect(reviews.at(-1)?.scope).toBe("Discard the working lab and run all");
		expect(opened.map((lab) => lab.disposed)).toEqual([true, false]);
		expect(state.closed).toBe(1);
		expect(session.lab?.id).toBe("lab-2");
		expect(doc.cells().map((cell) => book.get(cell.id)?.latest.lab)).toEqual(["lab-2", "lab-2", "lab-2"]);
		expect(book.get(doc.cells()[0].id)?.latest.number).toBe(1);
	});

	it("holds the lab for a fresh replay while it discards the old one", async () => {
		const { session, doc, stage: state, reviews, ran, opened } = stage(three);
		await session.run(doc.cells()[0]);
		const disposing = Promise.withResolvers<void>();
		state.disposing = disposing.promise;
		const replay = session.runAll({ fresh: true });
		await settled();
		expect(session.activity).toEqual({ kind: "replay", fresh: true });
		expect(await session.run(doc.cells()[2])).toBe(false);
		await session.runAll({ fresh: false });
		expect(reviews.map((request) => request.scope)).toEqual(["Run cell", "Discard the working lab and run all"]);
		disposing.resolve();
		await replay;
		expect(ran).toEqual(["one", "one", "two", "three"]);
		expect(opened.map((lab) => lab.disposed)).toEqual([true, false]);
	});

	it("restarts by stopping every run, forgetting every result and discarding the lab", async () => {
		const running = Promise.withResolvers<ShellOutcome>();
		const {
			session,
			doc,
			book,
			opened,
			stage: state,
		} = stage(three, ({ signal }) => {
			signal.addEventListener("abort", () => running.resolve(exited(130)));
			return running.promise;
		});
		const run = session.run(doc.cells()[0]);
		await settled();
		let heard = 0;
		session.subscribe(() => heard++);
		await session.restart();
		expect(await run).toBe(false);
		expect(session.lab).toBeUndefined();
		expect(opened[0].disposed).toBe(true);
		expect(state.closed).toBe(1);
		expect(book.get(doc.cells()[0].id)).toBeUndefined();
		expect(heard).toBeGreaterThan(0);
	});

	it("marks the results at and below a cell that runs again, and all of them when a terminal is typed in", async () => {
		const { session, doc, book } = stage(three);
		const [one, two, three_] = doc.cells();
		for (const cell of [one, two, three_]) await session.run(cell);
		const earlier = () => [one, two, three_].map((cell) => book.get(cell.id)?.latest.earlierState);
		expect(earlier()).toEqual([false, false, false]);
		await session.run(two);
		expect(earlier()).toEqual([false, false, true]);
		session.typed();
		expect(earlier()).toEqual([true, true, true]);
	});

	it("refuses a document that cannot run, and says why", async () => {
		const { session, said, reviews } = stage(`${fence("sh node1", "one")}\n\n\`\`\`sh node1\nopen`);
		await session.runAll({ fresh: false });
		expect(said).toEqual(["Line 5 · Close the fence at the start of a line."]);
		expect(reviews).toEqual([]);
	});
});
