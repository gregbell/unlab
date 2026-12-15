import type { KeyedCell, NotebookDocument } from "./document.ts";

/** What a Run all or a Verify runs: the cells of one revision of a document, as they were when it was asked for. */
export interface Plan {
	/** The document's revision then. The plan is stale once the document has another. */
	readonly revision: number;
	readonly source: string;
	/** Every block, for the review of what will run and what will not. */
	readonly cells: readonly KeyedCell[];
	readonly runs: readonly KeyedCell[];
}

export type Freeze =
	| { readonly kind: "plan"; readonly plan: Plan }
	/** The document cannot be run as it is. `notice` says why. */
	| { readonly kind: "refused"; readonly notice: string };

export function freeze(document: NotebookDocument): Freeze {
	const cells = document.cells();
	const bad = cells.find((cell) => cell.kind === "invalid");
	if (bad) return { kind: "refused", notice: `Line ${bad.line} · ${bad.diagnostic}` };
	const runs = cells.filter((cell) => cell.kind === "run");
	if (!runs.length) return { kind: "refused", notice: "Nothing to run" };
	return { kind: "plan", plan: { revision: document.revision, source: document.source, cells, runs } };
}

/** Stops waiting once the signal aborts. The work goes on and settles by itself. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal) {
	return new Promise<T>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		if (signal.aborted) abort();
		signal.addEventListener("abort", abort, { once: true });
		void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}
