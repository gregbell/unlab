import { type Execution, isLive } from "./outcome.ts";

/** Marks that say what a result can no longer be trusted for. None of them changes how the run ended. */
export interface Flags {
	readonly edited: boolean;
	readonly sessionGone: boolean;
	readonly earlierState: boolean;
}

/** What the description of a run is made from. */
export interface Described {
	readonly number: number;
	/** The session a shell cell ran in, or the info string of a Lab Command cell. */
	readonly target: string;
	readonly execution: Execution;
	readonly output: string;
	readonly generation?: string;
	readonly start: number;
	readonly end: number;
}

export interface ResultText {
	/** The mark, the status and the output, each only when it has something to say. */
	readonly lines: readonly string[];
	/** One line for Run details. Empty until the run settles. */
	readonly details: string;
}

function status(execution: Execution): string {
	switch (execution.kind) {
		case "preparing":
		case "running":
			return "Running";
		case "interrupting":
			return "Interrupt sent. The command may still be running. Open terminal or Restart lab to end it.";
		case "passed":
			return "";
		case "failed":
			// A Lab Command that ran and failed reads as it always has, like one that was refused.
			return execution.exit === null ? "Blocked" : "Failed";
		case "blocked":
			return "Blocked";
		case "unknown":
			return "Unknown";
		case "interrupted":
			return execution.exit === null ? "Interrupted" : `Interrupted · exit ${execution.exit}`;
		case "cancelled":
			return "Interrupted";
		case "timedOut":
			return `Timed out after ${execution.seconds} seconds`;
	}
}

/** A run that ended with an exit status says so in its details. Any other says what it printed. */
function ending(run: Described): string {
	const { execution } = run;
	if (execution.kind === "passed") return `${run.target} · Passed · exit 0`;
	if (execution.kind === "failed" && execution.exit !== null) return `${run.target} · Failed · exit ${execution.exit}`;
	if (execution.kind === "interrupted" && execution.exit !== null)
		return `${run.target} · Interrupted · exit ${execution.exit}`;
	return run.output;
}

export function resultText(run: Described, flags: Flags): ResultText {
	const mark = flags.edited ? "Edited" : flags.sessionGone ? "Session gone" : flags.earlierState ? "Earlier state" : "";
	return {
		lines: [mark, status(run.execution), run.output].filter(Boolean),
		details: isLive(run.execution)
			? ""
			: [
					`Run ${run.number}`,
					ending(run),
					...(run.generation ? [run.generation] : []),
					`${Math.round(run.end - run.start)} ms`,
				].join(" · "),
	};
}
