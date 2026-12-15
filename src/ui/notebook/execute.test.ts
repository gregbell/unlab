import { describe, expect, it } from "vitest";
import { storeLab } from "../../../test/support/store-lab.ts";
import { createCommandService, type ParsedLine, VERBS } from "../../commands/index.ts";
import { type Attendant, executeCell } from "./execute.ts";
import type { NotebookLab } from "./lab.ts";
import { outputOf } from "./outcome.ts";
import type { Cell } from "./source.ts";

const NOTEBOOK_VERBS =
	"spawn rm ls exec write sh link plug unplug mkswitch rmswitch cable uncable vlan trunk stp priority cost topology macs capture pcap focus boot reboot poweroff checkpoint restore forget help";

function cell(code: string): Cell {
	const range = { start: 0, end: 0 };
	return { kind: "run", line: 1, header: range, body: range, info: "", code, language: "", ...range };
}

const never = new AbortController().signal;

function notebookOf(lab: ReturnType<typeof storeLab>, confirm = true) {
	const asked: string[] = [];
	const attendant: Attendant = {
		confirm(question) {
			asked.push(question);
			return confirm;
		},
		show() {},
	};
	const commands = createCommandService({ registry: lab.registry, store: lab.store });
	// The runner reads only these parts of a lab.
	const notebook = { lifetime: never, store: lab.store, commands } as unknown as NotebookLab;
	return { notebook, commands, asked, run: { signal: never, attendant } };
}

describe("executeCell", () => {
	it("runs exactly the verbs that Notebooks offer", async () => {
		const { notebook, commands, run } = notebookOf(storeLab());
		commands.parse = (line) =>
			({
				verb: line,
				danger: false,
				run: async () => ({ kind: "visible", text: `ran ${line}`, data: null }),
			}) as unknown as ParsedLine;
		const ran: string[] = [];
		for (const { name } of VERBS) {
			const { outcome } = await executeCell(notebook, cell(name), run);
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
		const { notebook, asked, run } = notebookOf(lab);
		expect(await executeCell(notebook, cell("rm node2"), run)).toMatchObject({ outcome: { kind: "done" } });
		expect(asked).toEqual([expect.stringMatching(/^Remove node2\?\n\n/)]);
		expect(lab.store.state.machines.node2).toBeUndefined();
	});

	it("leaves the lab as it was when the person says no", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const { notebook, run } = notebookOf(lab, false);
		const stopped = await executeCell(notebook, cell("ls\nrm node2"), run);
		expect(stopped.outcome).toEqual({ kind: "rejected", line: 3, reason: "Cancelled.", dispatched: false });
		expect(outputOf(stopped)).toBe("Line 3 · Cancelled.");
		expect(lab.store.state.machines.node2).toBeDefined();
	});

	it("refuses a dangerous line when nobody is there to ask", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const { notebook } = notebookOf(lab);
		const { outcome } = await executeCell(notebook, cell("rm node2"), { signal: never });
		expect(outcome).toEqual({ kind: "rejected", line: 2, reason: "Confirmation required for rm.", dispatched: false });
		expect(lab.store.state.machines.node2).toBeDefined();
	});
});
