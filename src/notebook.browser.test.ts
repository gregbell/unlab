import { expect, test } from "vitest";
import source from "../test/notebooks/two-crossings.unlab.md?raw";
import type { MachineName, SessionId } from "./model/index.ts";
import { createNotebookLab } from "./notebook-lab.ts";
import { runCell } from "./notebook-run.ts";
import { parseNotebook } from "./ui/notebook/source.ts";

const manifest = await (await fetch("/distros/distros.json")).json();
test.skipIf(!manifest.distros.some((d: { name: string }) => d.name === "debian"))(
	"Two crossings runs without mounting a terminal",
	async () => {
		const lab = await createNotebookLab(manifest, () => {});
		try {
			const cells = parseNotebook(source);
			expect(cells).toHaveLength(6);
			const run = async (i: number) => {
				const result = await runCell(lab, cells[i], AbortSignal.timeout(60000));
				expect(result.exitCode, result.output).toBe(0);
				return result.output;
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
			await expect(run(0)).rejects.toThrow(/client/);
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
			const verifier = await createNotebookLab(manifest, () => {});
			owned.push(verifier.id);
			const command = parseNotebook(source)[0];
			const controller = new AbortController();
			try {
				const boot = runCell(verifier, { ...command, code: "spawn 1 debian --name client" }, controller.signal);
				if (cycle === 2) {
					controller.abort();
					await expect(boot).rejects.toThrow();
				} else {
					await boot;
					const cell = parseNotebook('~~~bash client\ntest -z "$peer" && peer=server\n~~~')[0];
					expect((await runCell(verifier, cell, controller.signal)).exitCode).toBe(0);
				}
			} finally {
				await verifier.dispose();
			}
			expect((await navigator.locks.query()).held?.some((lock) => owned.some((id) => lock.name?.includes(id)))).toBe(
				false,
			);
			expect((await indexedDB.databases()).some((db) => owned.some((id) => db.name?.includes(id)))).toBe(false);
			await expect(runCell(verifier, command, controller.signal)).rejects.toThrow();
		}
	},
	240000,
);

test.skipIf(!manifest.distros.some((d: { name: string }) => d.name === "debian"))(
	"exec with a bare machine means its console, not the shell opened last",
	async () => {
		const lab = await createNotebookLab(manifest, () => {});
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
				const done = runCell(lab, cells[i], signal).catch((error: Error) => error);
				await expect.poll(() => lab.store.state.sessions[session]?.shell, { timeout: 10000 }).toBe("running");
				return { done };
			};
			await runCell(lab, cells[0], signal);
			expect(lab.store.state.machines["web" as MachineName]?.activeSession).toBe("web:sh1");
			const console = await sleeping(1, "web:console" as SessionId);
			await expect(runCell(lab, cells[3], signal)).rejects.toThrow(
				"and web:console is running a program. Nothing was changed.",
			);
			expect(await console.done).toMatchObject({ exitCode: 0 });
			const shell = await sleeping(2, "web:sh1" as SessionId);
			expect((await runCell(lab, cells[3], signal)).output).toMatch(/ran in 1 console/);
			expect(await shell.done).toMatchObject({ exitCode: 0 });
		} finally {
			await lab.dispose();
		}
	},
	180000,
);
