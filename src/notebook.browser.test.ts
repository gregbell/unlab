import { expect, test } from "vitest";
import source from "../test/notebooks/two-crossings.unlab.md?raw";
import type { MachineName, SessionId } from "./model/index.ts";
import { notebookServices } from "./notebook-lab.ts";
import { executeCell } from "./ui/notebook/execute.ts";
import { outputOf, step } from "./ui/notebook/outcome.ts";
import { parseNotebook } from "./ui/notebook/source.ts";

const manifest = await (await fetch("/distros/distros.json")).json();
const { labs } = notebookServices(async () => manifest);
test.skipIf(!manifest.distros.some((d: { name: string }) => d.name === "debian"))(
	"Two crossings runs without mounting a terminal",
	async () => {
		const lab = await labs.open();
		try {
			const cells = parseNotebook(source);
			expect(cells).toHaveLength(6);
			const run = async (i: number) => {
				const event = await executeCell(lab, cells[i], { signal: AbortSignal.timeout(60000) });
				expect(step({ kind: "preparing" }, event), outputOf(event)).toEqual({ kind: "passed" });
				return outputOf(event);
			};
			await run(0);
			expect(await run(1)).toContain("10.88.0.12");
			expect(await run(2)).toContain("40");
			expect(await run(3)).toContain("10.88.0.12");
			const icmp = () =>
				lab.capture
					.tail(500)
					.filter(
						(row) =>
							row.kind === "frame" &&
							row.proto === "ICMP" &&
							row.from.kind === "machine" &&
							row.to.kind === "machine" &&
							[row.from.name, row.to.name].sort().join() === "client,server",
					);
			const before = icmp().length;
			expect(before).toBeGreaterThan(0);
			await run(4);
			expect(icmp()).toHaveLength(before);
			expect(await run(5)).not.toContain("40ms");
			expect((await executeCell(lab, cells[0], { signal: AbortSignal.timeout(60000) })).outcome).toMatchObject({
				kind: "rejected",
				reason: expect.stringContaining("client"),
				dispatched: false,
			});
		} finally {
			await lab.dispose();
		}
	},
	180000,
);

test.skipIf(!manifest.distros.some((d: { name: string }) => d.name === "debian"))(
	"five verification lifetimes release their workers, locks and guest disks after cancellation and success",
	async () => {
		const owned: string[] = [];
		for (let cycle = 0; cycle < 5; cycle++) {
			const verifier = await labs.open();
			owned.push(verifier.id);
			const command = parseNotebook(source)[0];
			const controller = new AbortController();
			try {
				const { signal } = controller;
				const boot = executeCell(verifier, { ...command, code: "spawn 1 debian --name client" }, { signal });
				if (cycle === 2) {
					controller.abort();
					expect((await boot).outcome).toEqual({ kind: "stopped" });
				} else {
					expect((await boot).outcome.kind).toBe("done");
					const cell = parseNotebook('~~~bash client\ntest -z "$peer" && peer=server\n~~~')[0];
					expect((await executeCell(verifier, cell, { signal })).outcome).toMatchObject({ kind: "exited", exit: 0 });
				}
			} finally {
				await verifier.dispose();
			}
			expect((await navigator.locks.query()).held?.some((lock) => owned.some((id) => lock.name?.includes(id)))).toBe(
				false,
			);
			expect((await indexedDB.databases()).some((db) => owned.some((id) => db.name?.includes(id)))).toBe(false);
			expect((await executeCell(verifier, command, { signal: controller.signal })).outcome).toEqual({
				kind: "stopped",
			});
		}
	},
	240000,
);

test.skipIf(!manifest.distros.some((d: { name: string }) => d.name === "debian"))(
	"exec with a bare machine means its console, not the shell opened last",
	async () => {
		const lab = await labs.open();
		try {
			const cells = parseNotebook(
				[
					"```unlab\nspawn 1 debian --name web\nsh web\n```",
					"```sh web:console\nsleep 10\n```",
					"```sh web:sh1\nsleep 10\n```",
					"```unlab\nexec web -- tty\n```",
				].join("\n\n"),
			);
			const signal = AbortSignal.timeout(90000);
			const sleeping = async (i: number, session: SessionId) => {
				const done = executeCell(lab, cells[i], { signal }).then((event) => event.outcome);
				await expect.poll(() => lab.store.state.sessions[session]?.shell, { timeout: 10000 }).toBe("running");
				return { done };
			};
			await executeCell(lab, cells[0], { signal });
			expect(lab.store.state.machines["web" as MachineName]?.activeSession).toBe("web:sh1");
			const console = await sleeping(1, "web:console" as SessionId);
			expect((await executeCell(lab, cells[3], { signal })).outcome).toMatchObject({
				kind: "rejected",
				reason: expect.stringContaining("and web:console is running a program. Nothing was changed."),
				dispatched: false,
			});
			expect(await console.done).toMatchObject({ exit: 0 });
			const shell = await sleeping(2, "web:sh1" as SessionId);
			expect((await executeCell(lab, cells[3], { signal })).outcome).toMatchObject({
				kind: "done",
				output: expect.stringMatching(/ran in 1 console/),
			});
			expect(await shell.done).toMatchObject({ exit: 0 });
		} finally {
			await lab.dispose();
		}
	},
	180000,
);
