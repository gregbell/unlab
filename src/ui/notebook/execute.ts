import { runConfirmed } from "../../commands/approval.ts";
import { isLineError } from "../../commands/index.ts";
import type { SessionId } from "../../model/index.ts";
import type { NotebookLab } from "./lab.ts";
import type { LinesOutcome, Settling } from "./outcome.ts";
import type { Cell } from "./source.ts";

export interface CellRun {
	readonly signal: AbortSignal;
	/** Called when the cell first hands a command to the lab. */
	readonly submitted?: () => void;
	readonly stream?: (text: string) => void;
	/** Asked before each Lab Command line. False stops the cell there. */
	readonly stillCurrent?: () => boolean;
	/** The person at the page. Without one, a line that needs a yes is refused and no window opens. */
	readonly attendant?: Attendant;
}

export interface Attendant {
	confirm(question: string): boolean;
	/** Shows a session's terminal, or the packets when none is named. */
	show(session?: SessionId): void;
}

const active = new WeakSet<NotebookLab>();

/** Runs one cell and says what became of it. A stop, a refusal and a failure are all answers, never rejections. */
export async function executeCell(lab: NotebookLab, cell: Cell, run: CellRun): Promise<Settling> {
	const signal = AbortSignal.any([run.signal, lab.lifetime]);
	if (cell.kind !== "run")
		return {
			kind: "lines",
			outcome: { kind: "rejected", reason: cell.diagnostic ?? "Nothing to run", dispatched: false },
		};
	if (!cell.session) return { kind: "lines", outcome: await lines(lab, cell, signal, run) };
	const session = cell.session;
	if (signal.aborted) return { kind: "shell", outcome: { kind: "withdrawn" } };
	if (!lab.store.state.sessions[session])
		return { kind: "shell", outcome: { kind: "refused", reason: `Open ${session} before running this cell.` } };
	const outcome = await lab.shell({
		session,
		body: cell.code,
		language: cell.language === "bash" ? "bash" : "sh",
		signal,
		submitted: () => run.submitted?.(),
		stream: (text) => run.stream?.(text),
	});
	return { kind: "shell", outcome };
}

async function lines(lab: NotebookLab, cell: Cell, signal: AbortSignal, run: CellRun): Promise<LinesOutcome> {
	if (signal.aborted) return { kind: "stopped" };
	if (active.has(lab)) return { kind: "rejected", reason: "Another Lab Command is running.", dispatched: false };
	active.add(lab);
	const printed: string[] = [];
	let submitted = false;
	try {
		for (const [i, text] of cell.code.split("\n").entries()) {
			if (!text.trim()) continue;
			if (signal.aborted) return { kind: "stopped" };
			if (run.stillCurrent && !run.stillCurrent())
				return { kind: "rejected", reason: "Source changed. Replay stopped.", dispatched: false };
			const line = cell.line + i + 1;
			const rejected = (reason: string): LinesOutcome => ({ kind: "rejected", line, reason, dispatched: false });
			const parsed = lab.commands.parse(text);
			if (isLineError(parsed)) return rejected(parsed.message);
			if (!lab.commands.registry.find(parsed.verb)?.inNotebooks)
				return rejected(`${parsed.verb} is unavailable in Notebooks.`);
			const { attendant } = run;
			if (parsed.danger && !attendant) return rejected(`Confirmation required for ${parsed.verb}.`);
			if (!submitted) run.submitted?.();
			submitted = true;
			const context = { source: "bar", signal, waitForCompletion: true, unattended: true } as const;
			const ask = (question: string) => attendant?.confirm(question) ?? false;
			const result = await runConfirmed(parsed, lab.store.state, context, ask).catch((error: unknown) =>
				error instanceof Error ? error : new Error(String(error)),
			);
			if (signal.aborted && result instanceof Error) return { kind: "stopped" };
			if (result instanceof Error) return rejected(result.message);
			if (result.kind === "failed") return rejected(result.error.message);
			if (parsed.verb === "capture") attendant?.show();
			if (parsed.verb === "focus") {
				const { keyboard, machines } = lab.store.state;
				if (keyboard.kind === "pane") attendant?.show(machines[keyboard.machine]?.activeSession);
			}
			if (result.kind === "visible") printed.push(result.text);
			else {
				printed.push(
					result.header,
					...result.blocks.map((b) => `${b.machine} · ${b.lastLine}`),
					...(result.rows?.map((r) => `${r.term} · ${r.text}`) ?? []),
				);
				if (result.blocks.some((b) => b.status.kind === "unknown"))
					return { kind: "uncertain", line, reason: printed.join("\n") };
				if (result.blocks.some((b) => b.status.kind === "skipped" || (b.status.kind === "exit" && b.status.code !== 0)))
					return { kind: "rejected", line, reason: printed.join("\n"), dispatched: true };
			}
			run.stream?.(printed.join("\n"));
		}
		return { kind: "done", output: printed.join("\n") };
	} finally {
		active.delete(lab);
	}
}
