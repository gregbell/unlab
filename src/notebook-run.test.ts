import { afterEach, describe, expect, it, vi } from "vitest";
import { storeLab } from "../test/support/store-lab.ts";
import { createCommandService, type ParsedLine, VERBS } from "./commands/index.ts";
import type { NotebookLab } from "./notebook-lab.ts";
import { runCell } from "./notebook-run.ts";
import type { Cell } from "./ui/index.ts";
import { outputOf } from "./ui/notebook/outcome.ts";

const NOTEBOOK_VERBS =
	"spawn rm ls exec write sh link plug unplug mkswitch rmswitch cable uncable vlan trunk stp priority cost topology macs capture pcap focus boot reboot poweroff checkpoint restore forget help";

function cell(code: string): Cell {
	const range = { start: 0, end: 0 };
	return { kind: "run", line: 1, header: range, body: range, info: "", code, language: "", ...range };
}

function notebookOf(lab: ReturnType<typeof storeLab>, confirm = true) {
	const asked: string[] = [];
	vi.stubGlobal("window", {
		confirm(question: string) {
			asked.push(question);
			return confirm;
		},
	});
	const commands = createCommandService({ registry: lab.registry, store: lab.store });
	const notebook = {
		signal: new AbortController().signal,
		store: lab.store,
		commands,
		actions: { download() {}, show() {} },
	};
	// The runner reads only these parts of a lab.
	return { notebook: notebook as unknown as NotebookLab, commands, asked };
}

const never = new AbortController().signal;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("runCell", () => {
	it("runs exactly the verbs that Notebooks offer", async () => {
		const { notebook, commands } = notebookOf(storeLab());
		commands.parse = (line) =>
			({
				verb: line,
				danger: false,
				run: async () => ({ kind: "visible", text: `ran ${line}`, data: null }),
			}) as unknown as ParsedLine;
		const ran: string[] = [];
		for (const { name } of VERBS) {
			const { outcome } = await runCell(notebook, cell(name), { signal: never });
			if (outcome.kind === "done") ran.push(name);
			else
				expect(outcome).toEqual({
					kind: "rejected",
					line: 2,
					reason: `${name} is unavailable in Notebooks.`,
					dispatched: false,
				});
		}
		expect(ran).toEqual(NOTEBOOK_VERBS.split(" "));
	});

	it("asks before a dangerous line and runs it with the approval for what was asked", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const { notebook, asked } = notebookOf(lab);
		expect(await runCell(notebook, cell("rm node2"), { signal: never })).toMatchObject({ outcome: { kind: "done" } });
		expect(asked).toEqual([expect.stringMatching(/^Remove node2\?\n\n/)]);
		expect(lab.store.state.machines.node2).toBeUndefined();
	});

	it("leaves the lab as it was when the person says no", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const { notebook } = notebookOf(lab, false);
		const stopped = await runCell(notebook, cell("ls\nrm node2"), { signal: never });
		expect(stopped.outcome).toEqual({ kind: "rejected", line: 3, reason: "Cancelled.", dispatched: false });
		expect(outputOf(stopped)).toBe("Line 3 · Cancelled.");
		expect(lab.store.state.machines.node2).toBeDefined();
	});
});
