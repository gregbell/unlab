import { expect, test } from "vitest";
import source from "../test/notebooks/two-crossings.unlab.md?raw";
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
