import { afterEach, describe, expect, it, vi } from "vitest";
import { storeLab } from "../test/support/store-lab.ts";
import { createCommandService, type ParsedLine, VERBS } from "./commands/index.ts";
import type { NotebookLab } from "./notebook-lab.ts";
import { runCell } from "./notebook-run.ts";
import type { Cell } from "./ui/index.ts";

vi.mock("./ui/index.ts", () => ({ exerciseReader: () => import("./ui/exercise/execution.ts") }));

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
			const outcome = await runCell(notebook, cell(name), new AbortController().signal).then(
				() => "ran",
				(error: Error) => error.message,
			);
			if (outcome === "ran") ran.push(name);
			else expect(outcome).toBe(`Line 2 · ${name} is unavailable in Notebooks.`);
		}
		expect(ran).toEqual(NOTEBOOK_VERBS.split(" "));
	});

	it("asks before a dangerous line and runs it with the approval for what was asked", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const { notebook, asked } = notebookOf(lab);
		await runCell(notebook, cell("rm node2"), new AbortController().signal);
		expect(asked).toEqual([expect.stringMatching(/^Remove node2\?\n\n/)]);
		expect(lab.store.state.machines.node2).toBeUndefined();
	});

	it("leaves the lab as it was when the person says no", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const { notebook } = notebookOf(lab, false);
		await expect(runCell(notebook, cell("rm node2"), new AbortController().signal)).rejects.toThrow("Cancelled.");
		expect(lab.store.state.machines.node2).toBeDefined();
	});
});
