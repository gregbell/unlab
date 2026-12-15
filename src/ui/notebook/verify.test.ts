import { describe, expect, it } from "vitest";
import { createDocument } from "./document.ts";
import type { LabId, NotebookLab, ShellRequest } from "./lab.ts";
import type { ShellOutcome } from "./outcome.ts";
import { freeze } from "./plan.ts";
import { createVerifier, type VerifyReport, verifySummary, verifyText } from "./verify.ts";

const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;
const frozen = freeze(createDocument([fence("unlab", "spawn 1"), fence("sh node1", "id")].join("\n\n")));
if (frozen.kind !== "plan") throw new Error(frozen.notice);
const environment = { kernel: "kernel-6", unkernel: "0.3.0", images: ["alpine-3", "debian-13"] };
const report = (rest: Pick<VerifyReport, "verdict" | "reason" | "cells"> & Partial<VerifyReport>): VerifyReport => ({
	plan: frozen.plan,
	saved: 4,
	environment,
	ms: 1250,
	...rest,
});

describe("a Verify report", () => {
	it("reads as passed, with what the lab was built from and every cell", () => {
		const passed = report({
			verdict: "Passed",
			reason: "",
			cells: [
				{ info: "unlab", exit: 0, output: "node1 started" },
				{ info: "sh node1", exit: 0, output: "uid=0(root)" },
			],
		});
		expect(verifySummary(passed, false)).toBe("Verify · Passed · 1250 ms");
		expect(verifyText(passed, false)).toBe(
			[
				"Verify passed · revision 4 · 2 cells · 1250 ms",
				"Revision 4 · 2 cells · unkernel 0.3.0 · kernel-6",
				"alpine-3, debian-13",
				"unlab · exit 0",
				"node1 started",
				"sh node1 · exit 0",
				"uid=0(root)",
			].join("\n"),
		);
	});

	it("says why it failed and that the document has changed since", () => {
		const failed = report({
			verdict: "Failed",
			reason: "Line 5 · exit 1",
			cells: [{ info: "unlab", exit: 0, output: "" }],
		});
		expect(verifySummary(failed, true)).toBe("Verify · Failed · 1250 ms · Earlier revision");
		expect(verifyText(failed, true).split("\n")[0]).toBe("Verify · Line 5 · exit 1 (earlier revision)");
	});

	it("has no lab to name when it was stopped before it had one", () => {
		const cancelled = report({ verdict: "Cancelled", reason: "Stopped", cells: [], environment: undefined });
		expect(verifySummary(cancelled, false)).toBe("Verify · Cancelled · 1250 ms");
		expect(verifyText(cancelled, false)).toBe("Verify · Stopped");
	});
});

const exited = (exit: number, output = ""): ShellOutcome => ({
	kind: "exited",
	exit,
	output,
	truncated: false,
	generation: "1",
});

/** A verifier over labs whose one shell answers as `shell` says. */
function stage(source: string, shell: (request: ShellRequest) => Promise<ShellOutcome> = async () => exited(0)) {
	const doc = createDocument(source);
	const state = {
		doc,
		said: [] as string[],
		progress: [] as string[],
		/** What the reader answers, after doing whatever else they do meanwhile. */
		review: () => true,
		opened: 0,
		disposed: 0,
	};
	const verifier = createVerifier({
		labs: {
			async open(events) {
				// Nobody attends a lab that verifies.
				expect(events).toBeUndefined();
				state.opened++;
				return {
					id: "clean" as LabId,
					lifetime: new AbortController().signal,
					store: { state: { sessions: { "node1:console": {} } } },
					shell,
					async dispose() {
						state.disposed++;
					},
				} as unknown as NotebookLab;
			},
			environment: async () => environment,
		},
		document: doc,
		review: async () => state.review(),
		origin: () => "",
		tell: (text) => state.said.push(text),
		progress: (text) => state.progress.push(text),
		saved: async () => 7,
	});
	return { ...state, state, verifier };
}

const two = [fence("sh node1", "one"), fence("sh node1", "two")].join("\n\n");

describe("a verifier", () => {
	it("runs every cell in a lab of its own and discards the lab", async () => {
		const { verifier, state, progress } = stage(two, async ({ body }) => exited(0, `ran ${body}`));
		const report = await verifier.start();
		expect(report).toMatchObject({
			verdict: "Passed",
			reason: "",
			saved: 7,
			environment,
			cells: [
				{ info: "sh node1", exit: 0, output: "ran one" },
				{ info: "sh node1", exit: 0, output: "ran two" },
			],
		});
		expect(progress).toEqual(["Verify · 1 of 2 · sh node1", "Verify · 2 of 2 · sh node1"]);
		expect([state.opened, state.disposed]).toEqual([1, 1]);
		expect(verifier.running).toBe(false);
	});

	it("fails at the first cell that does not exit with 0, and names its line", async () => {
		const { verifier, state } = stage(two, async ({ body }) => exited(body === "one" ? 3 : 0));
		const report = await verifier.start();
		expect(report).toMatchObject({ verdict: "Failed", reason: "Line 1 · exit 3", cells: [{ exit: 3 }] });
		expect(state.disposed).toBe(1);
	});

	it("fails with what a cell said when the cell never ran", async () => {
		const { verifier } = stage(two, async () => ({ kind: "refused", reason: "The shell is busy." }));
		expect(await verifier.start()).toMatchObject({ verdict: "Failed", reason: "The shell is busy.", cells: [] });
	});

	it("is cancelled at once, and does not wait for a cell that ignores the stop", async () => {
		const { verifier, state } = stage(two, () => new Promise(() => {}));
		const heard: boolean[] = [];
		verifier.subscribe(() => heard.push(verifier.running));
		const started = verifier.start();
		await new Promise((resolve) => setTimeout(resolve));
		expect(verifier.running).toBe(true);
		expect(await verifier.start()).toBeUndefined();
		verifier.cancel();
		expect(await started).toMatchObject({ verdict: "Cancelled", reason: "Stopped", cells: [] });
		expect(heard).toEqual([true, false]);
		expect(state.disposed).toBe(1);
	});

	it("verifies nothing that the reader declines, or that changed during the review", async () => {
		const declined = stage(two);
		declined.state.review = () => false;
		expect(await declined.verifier.start()).toBeUndefined();
		expect(declined.state.opened).toBe(0);
		const edited = stage(two);
		edited.state.review = () => edited.doc.apply({ kind: "delete", id: edited.doc.cells()[0].id });
		expect(await edited.verifier.start()).toBeUndefined();
		expect(edited.state.said).toEqual(["Source changed during review. Run again."]);
		expect(edited.state.opened).toBe(0);
	});

	it("refuses a document with nothing to run", async () => {
		const { verifier, state } = stage("Words only.");
		expect(await verifier.start()).toBeUndefined();
		expect(state.said).toEqual(["Nothing to run"]);
	});
});
