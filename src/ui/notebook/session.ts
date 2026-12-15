import type { CellId, KeyedCell, NotebookDocument } from "./document.ts";
import { type Attendant, executeCell } from "./execute.ts";
import type { LabEvents, LabFactory, NotebookLab } from "./lab.ts";
import type { Settling } from "./outcome.ts";
import { freeze, untilAborted } from "./plan.ts";
import type { ResultBook } from "./results.ts";
import type { Reviewer } from "./review.ts";
import { topologySnapshot } from "./windows.ts";

/** What the working lab is being used for. A replay and cells run by hand never share it. */
export type Activity =
	| { readonly kind: "idle" }
	/** `runs` counts the cells that were started by hand and have not ended. */
	| { readonly kind: "manual"; readonly runs: number }
	/** `fresh` says the replay began by discarding the lab. */
	| { readonly kind: "replay"; readonly fresh: boolean };

/** The working lab of a document and every run in it. Verify has a lab of its own and is not here. */
export interface WorkingSession {
	/** Nothing until a cell first needs it. */
	readonly lab: NotebookLab | undefined;
	readonly activity: Activity;
	/** Runs one cell, after a review when one is due. True when it passed. */
	run(cell: KeyedCell): Promise<boolean>;
	/** Runs every cell from the top after a review, and stops at the first that does not pass. `fresh` discards the lab first. */
	runAll(options: { readonly fresh: boolean }): Promise<void>;
	stopReplay(): void;
	/** Stops the run of one cell. During a replay that stops the replay. */
	interrupt(id: CellId): void;
	/** A line was typed into a terminal, which changes the lab behind every result. */
	typed(): void;
	/** Stops every run, forgets every result and discards the lab. The next run opens a new one. */
	restart(): Promise<void>;
	/** Hears of every change to `lab` and `activity`, and of the end of every run. */
	subscribe(listener: () => void): () => void;
}

export interface SessionDeps {
	readonly labs: LabFactory;
	readonly document: NotebookDocument;
	readonly book: ResultBook;
	readonly review: Reviewer;
	readonly events: LabEvents;
	readonly attendant: Attendant;
	/** Where the document came from. Empty for one that was written here. */
	readonly origin: () => string;
	readonly tell: (text: string) => void;
	/** Settles what the page has yet to save. */
	readonly saved: () => Promise<unknown>;
	/** The lab is about to be discarded: time to close what shows it. */
	readonly closing: () => void;
}

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

export function createWorkingSession(deps: SessionDeps): WorkingSession {
	const { document: doc, book, tell } = deps;
	let lab: NotebookLab | undefined;
	let opening: Promise<NotebookLab> | undefined;
	let replay: { readonly fresh: boolean; readonly stop: AbortController } | undefined;
	const manual = new Set<AbortController>();
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of [...listeners]) listener();
	};
	async function open() {
		opening ??= deps.labs.open(deps.events).catch((e) => {
			opening = undefined;
			throw e;
		});
		const opened = await opening;
		if (lab !== opened) {
			lab = opened;
			notify();
		}
		return opened;
	}
	/** Marks the results that a change to the lab may have left behind: all of them, or all but those above a cell. */
	function earlier(from?: CellId) {
		const cells = doc.cells();
		const index = from ? cells.findIndex((cell) => cell.id === from) : 0;
		book.markEarlier(new Set(cells.slice(0, Math.max(0, index)).map((cell) => cell.id)));
	}
	async function execute(current: NotebookLab, cell: KeyedCell, stop: AbortSignal, stillCurrent?: () => boolean) {
		if (!replay) earlier(cell.session ? cell.id : undefined);
		const run = book.begin(cell.id, {
			lab: current.id,
			source: doc.source.slice(cell.start, cell.end),
			target: cell.session ?? cell.info,
			session: cell.session,
			start: current.now(),
		});
		if (!run) return false;
		if (stop.aborted) run.stop();
		stop.addEventListener("abort", run.stop, { once: true });
		try {
			// The runner answers with an outcome. A rejection is a fault of its own, after which nothing is certain.
			const event = await executeCell(current, cell, {
				signal: run.signal,
				submitted: run.submitted,
				stream: run.stream,
				stillCurrent,
				attendant: deps.attendant,
			}).catch((e: unknown): Settling => ({ kind: "shell", outcome: { kind: "lost", reason: message(e) } }));
			const shows =
				event.kind === "lines" &&
				event.outcome.kind === "done" &&
				cell.code.split("\n").some((line) => line.trim() === "topology");
			return run.settle(event, current.now(), shows ? topologySnapshot(current) : undefined);
		} finally {
			stop.removeEventListener("abort", run.stop);
			notify();
		}
	}
	/** Stops every run by hand, forgets every result and discards the lab. A replay is left to whoever started it. */
	async function discard() {
		book.reset();
		for (const stop of manual) stop.abort();
		deps.closing();
		const previous = lab ?? (await opening?.catch(() => undefined));
		lab = undefined;
		opening = undefined;
		notify();
		await previous?.dispose();
	}
	async function restart() {
		replay?.stop.abort();
		await discard();
	}
	return {
		get lab() {
			return lab;
		},
		get activity(): Activity {
			if (replay) return { kind: "replay", fresh: replay.fresh };
			return manual.size ? { kind: "manual", runs: manual.size } : { kind: "idle" };
		},
		async run(cell) {
			if (replay || book.live(cell.id)) return false;
			const { revision } = doc;
			const origin = deps.origin();
			// A document that was written here is reviewed once, before its lab opens.
			if ((origin || !lab) && !(await deps.review({ scope: "Run cell", origin, cells: [cell] }))) return false;
			if (doc.revision !== revision) return false;
			const stop = new AbortController();
			manual.add(stop);
			notify();
			try {
				const current = await open();
				if (stop.signal.aborted || current !== lab) return false;
				if (doc.revision !== revision) {
					tell("Source changed. Run again.");
					return false;
				}
				return await execute(current, cell, stop.signal);
			} catch (e) {
				tell(message(e));
				return false;
			} finally {
				manual.delete(stop);
				notify();
			}
		},
		async runAll({ fresh }) {
			if (replay || manual.size) return;
			await deps.saved();
			const frozen = freeze(doc);
			if (frozen.kind === "refused") return tell(frozen.notice);
			const { plan } = frozen;
			const scope = fresh ? "Discard the working lab and run all" : "Run all in the working lab";
			if (!(await deps.review({ scope, origin: deps.origin(), cells: plan.cells }))) return;
			const current = () => doc.revision === plan.revision;
			if (!current() || replay) return tell("Source changed during review. Run again.");
			const stop = new AbortController();
			// Held from here, so that no cell is run by hand in the lab it discards or the one it opens.
			replay = { fresh, stop };
			notify();
			let release: (() => void) | undefined;
			try {
				if (fresh) await discard();
				const opened = await open();
				// Typing in a terminal would change the lab under the replay.
				const lease = opened.reserveInput();
				if ("refused" in lease) throw new Error(lease.refused);
				release = lease.release;
				for (const [index, cell] of plan.runs.entries()) {
					stop.signal.throwIfAborted();
					if (!current()) throw new Error("Source changed. Replay stopped.");
					const hint = cell.session ? " · For interactive input, stop and run the cell manually." : "";
					tell(`Run all · ${index + 1} of ${plan.runs.length} · ${cell.info}${hint}`);
					// A stopped replay ends at once. The cell it was running settles by itself.
					if (!(await untilAborted(execute(opened, cell, stop.signal, current), stop.signal)))
						throw new Error(`Stopped at line ${cell.line}. Check the result below.`);
				}
				stop.signal.throwIfAborted();
				tell(current() ? "Run all passed" : "Source changed. Replay stopped.");
			} catch (e) {
				tell(stop.signal.aborted ? "Stopped" : message(e));
			} finally {
				release?.();
				replay = undefined;
				notify();
			}
		},
		stopReplay() {
			replay?.stop.abort();
		},
		interrupt(id) {
			if (replay) replay.stop.abort();
			else book.stop(id);
		},
		typed() {
			if (!replay) earlier();
		},
		restart,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
