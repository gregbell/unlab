import { describe, expect, test } from "vitest";
import { type Execution, outputOf, type RunEvent, type ShellOutcome, step } from "./outcome.ts";

const exited = (exit: number): RunEvent => ({
	kind: "shell",
	outcome: { kind: "exited", exit, output: "", truncated: false, generation: "1:client:console:7" },
});
const shell = (outcome: ShellOutcome): RunEvent => ({ kind: "shell", outcome });
const ended = (...events: RunEvent[]) => events.reduce<Execution>(step, { kind: "preparing" });

describe("step", () => {
	test("a shell cell runs once it is submitted and ends on its exit status", () => {
		expect(ended({ kind: "submitted" })).toEqual({ kind: "running" });
		expect(ended({ kind: "submitted" }, exited(0))).toEqual({ kind: "passed" });
		expect(ended({ kind: "submitted" }, exited(2))).toEqual({ kind: "failed", exit: 2 });
	});

	test("a cell that sent nothing is blocked, and one that was sent and lost is unknown", () => {
		expect(ended(shell({ kind: "refused", reason: "client:console is not open." }))).toEqual({
			kind: "blocked",
			reason: "client:console is not open.",
		});
		expect(ended({ kind: "submitted" }, shell({ kind: "lost", reason: "Unknown exit status." }))).toEqual({
			kind: "unknown",
			reason: "Unknown exit status.",
		});
	});

	test("Stop is asked once, and the exit status that follows is an interrupted one", () => {
		const stopping = ended({ kind: "submitted" }, { kind: "stop" });
		expect(stopping).toEqual({ kind: "interrupting" });
		expect(step(stopping, { kind: "stop" })).toBe(stopping);
		expect(step(stopping, exited(130))).toEqual({ kind: "interrupted", exit: 130 });
		expect(step(stopping, exited(0))).toEqual({ kind: "interrupted", exit: 0 });
		expect(step(stopping, shell({ kind: "lost", reason: "Shell changed." }))).toEqual({
			kind: "unknown",
			reason: "Shell changed.",
		});
	});

	test("a stop before anything was sent cancels the run", () => {
		expect(ended({ kind: "stop" }, shell({ kind: "withdrawn" }))).toEqual({ kind: "cancelled" });
	});

	test("a Lab Command cell passes when every line did, and says which kind of line stopped it", () => {
		const lines = (outcome: Extract<RunEvent, { kind: "lines" }>["outcome"]) => ended({ kind: "lines", outcome });
		expect(lines({ kind: "done", output: "ran" })).toEqual({ kind: "passed" });
		expect(lines({ kind: "rejected", line: 3, reason: "No.", dispatched: false })).toEqual({
			kind: "blocked",
			reason: "No.",
		});
		expect(lines({ kind: "rejected", line: 3, reason: "client · exit 1", dispatched: true })).toEqual({
			kind: "failed",
			exit: null,
		});
		expect(lines({ kind: "uncertain", line: 3, reason: "client · " })).toEqual({
			kind: "unknown",
			reason: "client · ",
		});
		expect(lines({ kind: "stopped" })).toEqual({ kind: "interrupted", exit: null });
	});

	test("a deadline times a run out", () => {
		expect(ended({ kind: "submitted" }, { kind: "timeout", seconds: 180 })).toEqual({ kind: "timedOut", seconds: 180 });
	});

	test("nothing changes a run that has settled", () => {
		for (const settled of [ended(exited(0)), ended(exited(1)), ended({ kind: "stop" }, exited(130))] as const)
			for (const late of [{ kind: "stop" }, { kind: "submitted" }, exited(9), { kind: "timeout", seconds: 1 }] as const)
				expect(step(settled, late)).toBe(settled);
	});
});

describe("outputOf", () => {
	test("says when shell output was cut", () => {
		const outcome = { kind: "exited", exit: 0, output: "x", generation: "g" } as const;
		expect(outputOf({ kind: "shell", outcome: { ...outcome, truncated: false } })).toBe("x");
		expect(outputOf({ kind: "shell", outcome: { ...outcome, truncated: true } })).toBe("x\nOutput truncated");
	});

	test("names the line of a Lab Command that stopped the cell", () => {
		expect(
			outputOf({ kind: "lines", outcome: { kind: "rejected", line: 4, reason: "Cancelled.", dispatched: false } }),
		).toBe("Line 4 · Cancelled.");
		expect(outputOf({ kind: "lines", outcome: { kind: "uncertain", line: 2, reason: "exec ran" } })).toBe(
			"Line 2 · exec ran",
		);
		expect(
			outputOf({
				kind: "lines",
				outcome: { kind: "rejected", reason: "Another Lab Command is running.", dispatched: false },
			}),
		).toBe("Another Lab Command is running.");
	});

	test("says what a stop left undone", () => {
		expect(outputOf({ kind: "shell", outcome: { kind: "withdrawn" } })).toBe(
			"Interrupted before the command was sent.",
		);
		expect(outputOf({ kind: "lines", outcome: { kind: "stopped" } })).toBe("Interrupted. Later lines did not run.");
	});
});
