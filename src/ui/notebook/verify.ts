import type { NotebookDocument } from "./document.ts";
import { el } from "./dom.ts";
import { executeCell } from "./execute.ts";
import type { Environment, LabFactory, NotebookLab } from "./lab.ts";
import { outputOf } from "./outcome.ts";
import { freeze, type Plan, untilAborted } from "./plan.ts";
import type { Reviewer } from "./review.ts";

/** How one Verify went: every cell of a document, from the top, in a lab that nothing else has touched. */
export interface VerifyReport {
	/** What was verified. */
	readonly plan: Plan;
	/** The number of the saved draft that was verified. */
	readonly saved: number;
	/** What the lab was built from. Absent when Verify ended before it read that. */
	readonly environment?: Environment;
	/** The cells that ran to an exit status, in order. */
	readonly cells: readonly { readonly info: string; readonly exit: number; readonly output: string }[];
	readonly verdict: "Passed" | "Failed" | "Cancelled";
	/** Why it did not pass. Empty when it did. */
	readonly reason: string;
	readonly ms: number;
}

export interface Verifier {
	readonly running: boolean;
	/** Verifies the document as it is. Nothing comes back when the document cannot run, or the reader declines the review. */
	start(): Promise<VerifyReport | undefined>;
	cancel(): void;
	/** Hears when a Verify starts and when it ends. */
	subscribe(listener: () => void): () => void;
}

export interface VerifierDeps {
	readonly labs: LabFactory;
	readonly document: NotebookDocument;
	readonly review: Reviewer;
	/** Where the document came from. Empty for one that was written here. */
	readonly origin: () => string;
	readonly tell: (text: string) => void;
	/** Says which cell is running. */
	readonly progress: (text: string) => void;
	/** Settles what the page has yet to save, and gives the number of the saved draft. */
	readonly saved: () => Promise<number>;
}

const seconds = 180;
const budget = 8 * 1024 * 1024;

/** One line for the head of the report. `earlier` says the document has changed since. */
export function verifySummary({ verdict, ms }: VerifyReport, earlier: boolean) {
	return `Verify · ${verdict} · ${ms} ms${earlier ? " · Earlier revision" : ""}`;
}

/** The whole report: how it ended, what the lab was built from, and each cell with its exit status and output. */
export function verifyText({ plan, saved, environment, cells, verdict, reason, ms }: VerifyReport, earlier: boolean) {
	const heading =
		verdict === "Passed"
			? `Verify passed · revision ${saved} · ${plan.runs.length} cells · ${ms} ms`
			: `Verify · ${reason}`;
	return [
		`${heading}${earlier ? " (earlier revision)" : ""}`,
		...(environment
			? [
					`Revision ${saved} · ${plan.runs.length} cells · unkernel ${environment.unkernel} · ${environment.kernel}\n${environment.images.join(", ")}`,
				]
			: []),
		...cells.map((cell) => `${cell.info} · exit ${cell.exit}\n${cell.output}`),
	].join("\n");
}

/** Where the report of the last Verify is read. It says when the document is no longer the one that was verified. */
export function verificationPanel(document: NotebookDocument) {
	const node = el("details", "verification");
	const summary = el("summary");
	const text = el("pre");
	node.hidden = true;
	node.append(summary, text);
	let shown: VerifyReport | undefined;
	const earlier = (report: VerifyReport) => document.source !== report.plan.source;
	document.subscribe(() => {
		if (shown) summary.textContent = verifySummary(shown, earlier(shown));
	});
	return {
		node,
		/** Shows a report, and gives its text. */
		show(report: VerifyReport) {
			shown = report;
			const full = verifyText(report, earlier(report));
			node.hidden = false;
			summary.textContent = verifySummary(report, earlier(report));
			text.textContent = full;
			return full;
		},
		hide() {
			shown = undefined;
			node.hidden = true;
			text.textContent = "";
		},
	};
}

export function createVerifier(deps: VerifierDeps): Verifier {
	const { document: doc, tell } = deps;
	let stop: AbortController | undefined;
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of [...listeners]) listener();
	};
	return {
		get running() {
			return stop !== undefined;
		},
		async start() {
			if (stop) return;
			const saved = await deps.saved();
			const frozen = freeze(doc);
			if (frozen.kind === "refused") {
				tell(frozen.notice);
				return;
			}
			const { plan } = frozen;
			const scope = `Verify in a clean lab · ${seconds} seconds per cell` as const;
			if (!(await deps.review({ scope, origin: deps.origin(), cells: plan.cells }))) return;
			if (doc.revision !== plan.revision || stop) {
				tell("Source changed during review. Run again.");
				return;
			}
			const controller = new AbortController();
			stop = controller;
			notify();
			const started = performance.now();
			const cells: { info: string; exit: number; output: string }[] = [];
			let environment: Environment | undefined;
			let lab: NotebookLab | undefined;
			let passed = false;
			let reason = "";
			let bytes = 0;
			try {
				const read = await deps.labs.environment();
				controller.signal.throwIfAborted();
				environment = read;
				// Nobody attends this lab: it asks nothing, shows nothing and keeps no downloads.
				lab = await deps.labs.open();
				for (const [index, cell] of plan.runs.entries()) {
					controller.signal.throwIfAborted();
					deps.progress(`Verify · ${index + 1} of ${plan.runs.length} · ${cell.info}`);
					const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(seconds * 1000)]);
					// A cell that ignores the stop is left behind with the lab.
					const event = await untilAborted(executeCell(lab, cell, { signal }), signal);
					signal.throwIfAborted();
					const { outcome } = event;
					if (outcome.kind !== "exited" && outcome.kind !== "done") throw new Error(outputOf(event));
					const exit = outcome.kind === "exited" ? outcome.exit : 0;
					bytes += new TextEncoder().encode(outcome.output).length;
					const kept = bytes <= budget ? outcome.output : "Output expired";
					const truncated = outcome.kind === "exited" && outcome.truncated;
					cells.push({ info: cell.info, exit, output: `${kept}${truncated ? "\nOutput truncated" : ""}` });
					if (exit !== 0) throw new Error(`Line ${cell.line} · exit ${exit}`);
				}
				controller.signal.throwIfAborted();
				passed = true;
			} catch (e) {
				reason = controller.signal.aborted
					? "Stopped"
					: e instanceof DOMException && e.name === "TimeoutError"
						? `Timed out after ${seconds} seconds`
						: e instanceof Error
							? e.message
							: String(e);
			} finally {
				try {
					await lab?.dispose();
				} catch (cause) {
					passed = false;
					reason += ` Cleanup failed. ${String(cause)}`;
				}
				stop = undefined;
				notify();
			}
			const cancelled = controller.signal.aborted;
			return {
				plan,
				saved,
				environment,
				cells,
				verdict: passed && !cancelled ? "Passed" : cancelled ? "Cancelled" : "Failed",
				reason: cancelled ? reason || "Stopped" : reason,
				ms: Math.round(performance.now() - started),
			};
		},
		cancel() {
			stop?.abort();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
