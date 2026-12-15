import { expect, test } from "vitest";
import type { Execution } from "./outcome.ts";
import { type Described, type Flags, resultText } from "./result-view.ts";

const plain: Flags = { edited: false, sessionGone: false, earlierState: false };
const run = (execution: Execution, more: Partial<Described> = {}): Described => ({
	number: 3,
	target: "client:console",
	execution,
	output: "out",
	start: 1000,
	end: 1840.4,
	...more,
});

test("a run that passed shows only its output", () => {
	expect(resultText(run({ kind: "passed" }, { generation: "1:client:console:412" }), plain)).toEqual({
		lines: ["out"],
		details: "Run 3 · client:console · Passed · exit 0 · 1:client:console:412 · 840 ms",
	});
});

test.each<[Execution, string, string]>([
	[{ kind: "failed", exit: 1 }, "Failed", "Run 3 · client:console · Failed · exit 1 · 840 ms"],
	[{ kind: "failed", exit: null }, "Blocked", "Run 3 · out · 840 ms"],
	[{ kind: "blocked", reason: "out" }, "Blocked", "Run 3 · out · 840 ms"],
	[{ kind: "unknown", reason: "out" }, "Unknown", "Run 3 · out · 840 ms"],
	[
		{ kind: "interrupted", exit: 130 },
		"Interrupted · exit 130",
		"Run 3 · client:console · Interrupted · exit 130 · 840 ms",
	],
	[{ kind: "interrupted", exit: null }, "Interrupted", "Run 3 · out · 840 ms"],
	[{ kind: "cancelled" }, "Interrupted", "Run 3 · out · 840 ms"],
	[{ kind: "timedOut", seconds: 180 }, "Timed out after 180 seconds", "Run 3 · out · 840 ms"],
])("a run that ended as %j says %s", (execution, status, details) => {
	expect(resultText(run(execution), plain)).toEqual({ lines: [status, "out"], details });
});

test("a run that has not settled has no details yet", () => {
	expect(resultText(run({ kind: "preparing" }, { output: "" }), plain)).toEqual({ lines: ["Running"], details: "" });
	expect(resultText(run({ kind: "running" }), plain)).toEqual({ lines: ["Running", "out"], details: "" });
	expect(resultText(run({ kind: "interrupting" }), plain).lines).toEqual([
		"Interrupt sent. The command may still be running. Open terminal or Restart lab to end it.",
		"out",
	]);
});

test("one mark leads the result, and an edit outranks the others", () => {
	const lines = (flags: Partial<Flags>) => resultText(run({ kind: "failed", exit: 1 }), { ...plain, ...flags }).lines;
	expect(lines({ edited: true, sessionGone: true, earlierState: true })).toEqual(["Edited", "Failed", "out"]);
	expect(lines({ sessionGone: true, earlierState: true })).toEqual(["Session gone", "Failed", "out"]);
	expect(lines({ earlierState: true })).toEqual(["Earlier state", "Failed", "out"]);
});
