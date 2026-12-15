import { isLineError } from "./commands/index.ts";
import type { NotebookLab } from "./notebook-lab.ts";
import type { Cell } from "./ui/index.ts";
import { exerciseReader } from "./ui/index.ts";

const allowed = new Set(
	"spawn rm ls exec write sh link plug unplug mkswitch rmswitch cable uncable vlan trunk stp priority cost topology macs capture pcap focus boot reboot poweroff checkpoint restore forget help".split(
		" ",
	),
);
const active = new WeakSet<NotebookLab>();
export async function runCell(
	lab: NotebookLab,
	cell: Cell,
	signal: AbortSignal,
	stream?: (text: string) => void,
	stillCurrent?: () => boolean,
) {
	signal = AbortSignal.any([signal, lab.signal]);
	signal.throwIfAborted();
	if (cell.kind !== "run") throw new Error(cell.diagnostic ?? "Nothing to run");
	if (cell.session) {
		const session = cell.session;
		if (!lab.store.state.sessions[session]) throw new Error(`Open ${session} before running this cell.`);
		return lab.engine.block({
			session,
			body: cell.code,
			language: cell.language === "bash" ? "bash" : "sh",
			signal,
			stream,
		});
	}
	if (active.has(lab)) throw new Error("Another Lab Command is running.");
	active.add(lab);
	const lines: string[] = [];
	try {
		for (const [i, line] of cell.code.split("\n").entries()) {
			if (!line.trim()) continue;
			signal.throwIfAborted();
			if (stillCurrent && !stillCurrent()) throw new Error("Source changed. Replay stopped.");
			const parsed = lab.commands.parse(line);
			const where = `Line ${cell.line + i + 1}`;
			if (isLineError(parsed)) throw new Error(`${where} · ${parsed.message}`);
			if (!allowed.has(parsed.verb)) throw new Error(`${where} · ${parsed.verb} is unavailable in Notebooks.`);
			if (parsed.danger && !lab.actions) throw new Error(`${where} · Confirmation required for ${parsed.verb}.`);
			const context = { source: "bar", signal, waitForCompletion: true, unattended: true } as const;
			const result = parsed.danger
				? await (await exerciseReader()).runConfirmed(parsed, lab.store.state, context, (q) => window.confirm(q))
				: await parsed.run(context);
			if (result.kind === "failed") throw new Error(`${where} · ${result.error.message}`);
			if (parsed.verb === "capture") lab.actions?.show();
			if (parsed.verb === "focus") {
				const { keyboard, machines } = lab.store.state;
				if (keyboard.kind === "pane") lab.actions?.show(machines[keyboard.machine]?.activeSession);
			}
			if (result.kind === "visible") lines.push(result.text);
			else {
				lines.push(
					result.header,
					...result.blocks.map((b) => `${b.machine} · ${b.lastLine}`),
					...(result.rows?.map((r) => `${r.term} · ${r.text}`) ?? []),
				);
				if (
					result.blocks.some(
						(b) =>
							b.status.kind === "skipped" ||
							b.status.kind === "unknown" ||
							(b.status.kind === "exit" && b.status.code !== 0),
					)
				)
					throw new Error(`${where} · ${lines.join("\n")}`);
			}
			stream?.(lines.join("\n"));
		}
		return { output: lines.join("\n"), exitCode: 0, truncated: false };
	} finally {
		active.delete(lab);
	}
}
