import type { HueNo, SessionId } from "../../model/index.ts";
import type { CellId } from "./document.ts";
import type { LabId } from "./lab.ts";
import { type Execution, isLive, outputOf, type Settling, step } from "./outcome.ts";

/** The network as it was when a run ended, for the figure under a cell that asks for the topology. */
export interface TopologySnapshot {
	/** The same facts in words, for a reader who does not see the figure. */
	readonly text: string;
	/** One row for each switch. The switch stands among what its ports hold. */
	readonly rows: readonly (readonly TopologyDevice[])[];
}
export interface TopologyDevice {
	readonly name: string;
	readonly label: string;
	/** The identity hue of a machine. A switch has none. */
	readonly hue: HueNo | null;
}

export interface RunRecord {
	/** The N of "Run N": runs are counted from the last restart of the lab. */
	readonly number: number;
	readonly cell: CellId;
	readonly lab: LabId;
	/** The cell's whole fence as it was submitted. */
	readonly source: string;
	/** The session a shell cell ran in, or the info string of a Lab Command cell. */
	readonly target: string;
	readonly session?: SessionId;
	readonly execution: Execution;
	readonly output: string;
	/** Names the shell that ran the cell. */
	readonly generation?: string;
	readonly topology?: TopologySnapshot;
	/** On the lab's clock, in milliseconds. `end` is 0 until the run settles. */
	readonly start: number;
	readonly end: number;
	/** The lab was changed after this run, by a later run or by typing in a terminal. */
	readonly earlierState: boolean;
}

export interface CellResult {
	readonly latest: RunRecord;
	readonly previous?: RunRecord;
}

/** What only the runner of one run holds. Once another run of the cell begins, or the book is reset, it writes nothing. */
export interface RunHandle {
	/** Aborts when the run is asked to stop. */
	readonly signal: AbortSignal;
	submitted(): void;
	/** Replaces the output so far. Ignored once the run has settled. */
	stream(text: string): void;
	/** Asks the run to stop. Asking again does nothing. */
	stop(): void;
	/** Ends the run at `end` on the lab's clock. True when it passed, and never for a run the book has let go of. */
	settle(event: Settling, end: number, topology?: TopologySnapshot): boolean;
}

export type Beginning = Pick<RunRecord, "lab" | "source" | "target" | "session" | "start">;

/** The latest run of every cell and the one before it, by the cell's id. */
export interface ResultBook {
	get(id: CellId): CellResult | undefined;
	/** A run of the cell has begun and has not settled. */
	live(id: CellId): boolean;
	/** Begins a run of a cell and keeps its last run as the previous one. Null while the cell has a live run. */
	begin(id: CellId, run: Beginning): RunHandle | null;
	/** Asks the live run of a cell to stop. */
	stop(id: CellId): void;
	/** Forgets a cell's result. A live run is left alone. */
	clear(id: CellId): void;
	/**
	 * Marks every result as from an earlier state of the lab, except those of the cells in `above`. A result whose cell
	 * is out of the document is marked too, since nothing says it ran above.
	 */
	markEarlier(above: ReadonlySet<CellId>): void;
	/** For a restart of the lab: stops every live run, forgets every result and counts runs from one again. */
	reset(): void;
	subscribe(listener: (id: CellId) => void): () => void;
}

interface Entry {
	latest: RunRecord;
	previous?: RunRecord;
	/** Never reused, unlike the number a reader sees, so a handle from before a reset cannot pass for a new run. */
	readonly run: number;
	readonly controller: AbortController;
}

const size = (text: string) => new TextEncoder().encode(text).length;

export function createResultBook(budget = 8 * 1024 * 1024): ResultBook {
	const entries = new Map<CellId, Entry>();
	const listeners = new Set<(id: CellId) => void>();
	let number = 0;
	let runs = 0;
	const notify = (id: CellId) => {
		for (const listener of [...listeners]) listener(id);
	};
	/** Keeps the newest output within the budget. Older output gives way first. */
	function expire() {
		let remaining = budget;
		const changed: CellId[] = [];
		for (const [id, entry] of [...entries].sort((a, b) => b[1].latest.start - a[1].latest.start)) {
			const kept = (record: RunRecord) => {
				const bytes = size(record.output);
				if (bytes <= remaining) {
					remaining -= bytes;
					return record;
				}
				return { ...record, output: "Output expired" };
			};
			const latest = kept(entry.latest);
			if (latest !== entry.latest) changed.push(id);
			entry.latest = latest;
			entry.previous &&= kept(entry.previous);
		}
		return changed;
	}
	function stop(id: CellId, entry: Entry) {
		if (entry.controller.signal.aborted) return;
		if (entries.get(id) === entry && isLive(entry.latest.execution)) {
			entry.latest = { ...entry.latest, execution: step(entry.latest.execution, { kind: "stop" }) };
			notify(id);
		}
		entry.controller.abort();
	}
	return {
		get: (id) => entries.get(id),
		live(id) {
			const entry = entries.get(id);
			return entry !== undefined && isLive(entry.latest.execution);
		},
		begin(id, run) {
			const last = entries.get(id);
			if (last && isLive(last.latest.execution)) return null;
			const entry: Entry = {
				latest: {
					...run,
					number: ++number,
					cell: id,
					execution: { kind: "preparing" },
					output: "",
					end: 0,
					earlierState: false,
				},
				previous: last?.latest,
				run: ++runs,
				controller: new AbortController(),
			};
			entries.set(id, entry);
			notify(id);
			/** Writes to this run's record while it is the cell's live run. */
			const write = (change: (record: RunRecord) => Partial<RunRecord>) => {
				if (entries.get(id) !== entry || !isLive(entry.latest.execution)) return false;
				entry.latest = { ...entry.latest, ...change(entry.latest) };
				return true;
			};
			return {
				signal: entry.controller.signal,
				submitted() {
					if (write((record) => ({ execution: step(record.execution, { kind: "submitted" }) }))) notify(id);
				},
				stream(text) {
					if (write(() => ({ output: text }))) notify(id);
				},
				stop: () => stop(id, entry),
				settle(event, end, topology) {
					const settled = write((record) => ({
						execution: step(record.execution, event),
						output: outputOf(event),
						end,
						...(event.kind === "shell" && event.outcome.kind === "exited" && { generation: event.outcome.generation }),
						...(topology && { topology }),
					}));
					if (!settled) return false;
					for (const other of new Set([id, ...expire()])) notify(other);
					return entry.latest.execution.kind === "passed";
				},
			};
		},
		stop(id) {
			const entry = entries.get(id);
			if (entry) stop(id, entry);
		},
		clear(id) {
			const entry = entries.get(id);
			if (!entry || isLive(entry.latest.execution)) return;
			entries.delete(id);
			notify(id);
		},
		markEarlier(above) {
			for (const [id, entry] of entries) {
				if (above.has(id) || entry.latest.earlierState) continue;
				entry.latest = { ...entry.latest, earlierState: true };
				notify(id);
			}
		},
		reset() {
			const dropped = [...entries];
			entries.clear();
			number = 0;
			for (const [id, entry] of dropped) {
				entry.controller.abort();
				notify(id);
			}
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
