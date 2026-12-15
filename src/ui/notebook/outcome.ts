/** What became of a shell cell, as the lab saw it. Facts only: `step` says what they mean for the cell. */
export type ShellOutcome =
	| {
			readonly kind: "exited";
			readonly exit: number;
			readonly output: string;
			readonly truncated: boolean;
			/** Names the shell that ran the cell. A later cell that finds another one lost this shell's state. */
			readonly generation: string;
	  }
	/** Nothing of the cell ran. */
	| { readonly kind: "refused"; readonly reason: string }
	/** The cell was sent and no exit status came back. */
	| { readonly kind: "lost"; readonly reason: string }
	/** The run was stopped before the cell was sent. */
	| { readonly kind: "withdrawn" };

/** What became of a Lab Command cell, which runs one line at a time. */
export type LinesOutcome =
	| { readonly kind: "done"; readonly output: string }
	/**
	 * A line did not pass. `dispatched` says the line ran and a machine failed it; otherwise nothing was changed.
	 * `line` is absent when the cell stopped before reaching one.
	 */
	| { readonly kind: "rejected"; readonly line?: number; readonly reason: string; readonly dispatched: boolean }
	/** A line ran and a machine never said how it ended. */
	| { readonly kind: "uncertain"; readonly line: number; readonly reason: string }
	/** The run was stopped, and the lines after that did not run. */
	| { readonly kind: "stopped" };

/** How one run of a cell stands. Edited, Session gone and Earlier state are marks on a result and never one of these. */
export type Execution =
	| { readonly kind: "preparing" }
	| { readonly kind: "running" }
	/** Stop was asked once. The run is still watched until the shell answers. */
	| { readonly kind: "interrupting" }
	| { readonly kind: "blocked"; readonly reason: string }
	| { readonly kind: "passed" }
	/** `exit` is null for a Lab Command, which has no exit status of its own. */
	| { readonly kind: "failed"; readonly exit: number | null }
	| { readonly kind: "interrupted"; readonly exit: number | null }
	| { readonly kind: "unknown"; readonly reason: string }
	| { readonly kind: "timedOut"; readonly seconds: number }
	/** Stopped before anything was sent. */
	| { readonly kind: "cancelled" };

export type Live = Extract<Execution, { kind: "preparing" | "running" | "interrupting" }>;
export type Settled = Exclude<Execution, Live>;

export type RunEvent =
	| { readonly kind: "submitted" }
	| { readonly kind: "stop" }
	| { readonly kind: "timeout"; readonly seconds: number }
	| { readonly kind: "shell"; readonly outcome: ShellOutcome }
	| { readonly kind: "lines"; readonly outcome: LinesOutcome };

/** The events that end a run. */
export type Settling = Extract<RunEvent, { kind: "shell" | "lines" }>;

export const isLive = (execution: Execution): execution is Live =>
	execution.kind === "preparing" || execution.kind === "running" || execution.kind === "interrupting";

/** The only way a run changes. A settled run stays as it is, so a second Stop or a late event does nothing. */
export function step(current: Execution, event: RunEvent): Execution {
	if (!isLive(current)) return current;
	const stopping = current.kind === "interrupting";
	switch (event.kind) {
		case "submitted":
			return stopping ? current : { kind: "running" };
		case "stop":
			return stopping ? current : { kind: "interrupting" };
		case "timeout":
			return { kind: "timedOut", seconds: event.seconds };
		case "shell": {
			const { outcome } = event;
			if (outcome.kind === "refused") return { kind: "blocked", reason: outcome.reason };
			if (outcome.kind === "lost") return { kind: "unknown", reason: outcome.reason };
			if (outcome.kind === "withdrawn") return { kind: "cancelled" };
			if (stopping) return { kind: "interrupted", exit: outcome.exit };
			return outcome.exit === 0 ? { kind: "passed" } : { kind: "failed", exit: outcome.exit };
		}
		case "lines": {
			const { outcome } = event;
			if (outcome.kind === "stopped") return { kind: "interrupted", exit: null };
			if (outcome.kind === "uncertain") return { kind: "unknown", reason: outcome.reason };
			if (outcome.kind === "rejected")
				return outcome.dispatched ? { kind: "failed", exit: null } : { kind: "blocked", reason: outcome.reason };
			return stopping ? { kind: "interrupted", exit: 0 } : { kind: "passed" };
		}
	}
}

/** What a finished run leaves to read: its output, or the sentence that says why it has none. */
export function outputOf({ outcome }: Settling): string {
	switch (outcome.kind) {
		case "exited":
			return outcome.truncated ? `${outcome.output}\nOutput truncated` : outcome.output;
		case "done":
			return outcome.output;
		case "refused":
		case "lost":
			return outcome.reason;
		case "rejected":
		case "uncertain":
			return outcome.line === undefined ? outcome.reason : `Line ${outcome.line} · ${outcome.reason}`;
		case "withdrawn":
			return "Interrupted before the command was sent.";
		case "stopped":
			return "Interrupted. Later lines did not run.";
	}
}
