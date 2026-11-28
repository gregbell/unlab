// Check the unLAB kernel against upstream's own unkernel.wasm, then report on
// both: size, gzipped size, SHA-256, banner and boot time, and whether the two
// files are identical. It fails when the one-CPU kernel, or the multi-CPU one
// its bundle patches to, imports anything upstream's does not: wasm-ld turns an
// undefined symbol into an import, and the import traps when it is called.
// Given the pinned kernel (see kernel.ts), the release before this one, it
// reports on that too, and on the growth beside it that check-kernel.ts budgets.
//
//   node scripts/kernel-report.ts <unlab-kernel.wasm> <upstream unkernel.wasm> [--previous <pinned unlab-kernel.wasm>]
//     --unkernel <upstream checkout> --distro <alpine.erofs> --version <v> --commit <sha> --out <dir>
//
// scripts/build-kernel.sh runs it on what it built.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { createKernel } from "unkernel/node";
import { BUDGET, type Growth, growth, overBudget, SIGN_OFF_LABEL } from "./check-kernel.ts";
import { KERNEL } from "./kernel.ts";

const BOOTS = 3;

/** Each import of `ours` that `theirs` lacks, as module.name (kind). */
export function newImports(ours: WebAssembly.Module, theirs: WebAssembly.Module): string[] {
	const key = (i: WebAssembly.ModuleImportDescriptor) => `${i.module}.${i.name} (${i.kind})`;
	const have = new Set(WebAssembly.Module.imports(theirs).map(key));
	return WebAssembly.Module.imports(ours)
		.map(key)
		.filter((k) => !have.has(k));
}

interface Boot {
	ms: number;
	banner: string;
	cpus: number;
}

async function boot(kernel: string, distro: string, cpus: number): Promise<Boot> {
	const start = performance.now();
	const vm = await createKernel({ kernel, distro, cpus, memoryMiB: 256, log: () => {} });
	try {
		const { stdout, stderr, exitCode } = await vm.exec("/bin/sh", ["-c", "uname -v; nproc"]);
		const ms = performance.now() - start;
		if (exitCode !== 0) throw new Error(`${kernel} booted, and a first command failed: ${stderr}`);
		const [banner, n] = stdout.trim().split("\n");
		return { ms, banner, cpus: Number(n) };
	} finally {
		vm.stop();
	}
}

interface KernelFile {
	file: string;
	bytes: number;
	gzipBytes: number;
	sha256: string;
	banner: string;
	bootMs: number;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function fileReport(file: string, bytes: Uint8Array, boots: Boot[]): KernelFile {
	return {
		file,
		bytes: bytes.length,
		gzipBytes: gzipSync(bytes, { level: 9 }).length,
		sha256: sha256(bytes),
		banner: boots[0].banner,
		bootMs: Math.round(median(boots.map((b) => b.ms))),
	};
}

type Previous = KernelFile & { name: string; growth: Growth };

interface Report {
	version: string;
	commit: string;
	unlab: KernelFile;
	upstream: KernelFile;
	identical: boolean;
	cpus: number;
	previous: Previous | null;
}

const n = (x: number) => x.toLocaleString("en-US");
const plus = (x: number) => (x < 0 ? "" : "+");

function besidePrevious(unlab: KernelFile, p: Previous | null): string[] {
	if (!p) return ["There is no release before it."];
	const over = overBudget(unlab, p);
	const row = (what: string, f: (k: KernelFile) => string, change = "") =>
		`| ${what} | ${f(unlab)} | ${f(p)} | ${change} |`;
	return [
		`| | The unLAB kernel | ${p.name} | Change |`,
		"| --- | ---: | ---: | ---: |",
		row("Size", (k) => `${n(k.bytes)} bytes`),
		row("Gzipped", (k) => `${n(k.gzipBytes)} bytes`, `${plus(p.growth.gzipBytes)}${n(p.growth.gzipBytes)} bytes`),
		row(
			`Boot to a first command, median of ${BOOTS}`,
			(k) => `${n(k.bootMs)} ms`,
			`${plus(p.growth.bootPercent)}${p.growth.bootPercent.toFixed(1)}%`,
		),
		row("SHA-256", (k) => `\`${k.sha256}\``),
		"",
		over.length
			? `${over.join(" ")} A pull request that pins it needs the label \`${SIGN_OFF_LABEL}\`.`
			: `It is within the budget of ${n(BUDGET.gzipBytes)} bytes more gzipped and ${BUDGET.bootPercent}% more boot time.`,
	];
}

function markdown(r: Report): string {
	const row = (what: string, f: (k: KernelFile) => string) => `| ${what} | ${f(r.unlab)} | ${f(r.upstream)} |`;
	return [
		`Built from upstream unkernel ${r.version} (\`${r.commit}\`) with unLAB's config.`,
		"",
		"| | The unLAB kernel | Upstream's unkernel.wasm |",
		"| --- | ---: | ---: |",
		row("Size", (k) => `${n(k.bytes)} bytes`),
		row("Gzipped", (k) => `${n(k.gzipBytes)} bytes`),
		row(`Boot to a first command, median of ${BOOTS}`, (k) => `${n(k.bootMs)} ms`),
		row("SHA-256", (k) => `\`${k.sha256}\``),
		row("Banner", (k) => `\`${k.banner}\``),
		"",
		r.identical ? "The two files are identical." : "The two files differ.",
		`With two CPUs, the unLAB kernel boots and \`nproc\` prints ${r.cpus}.`,
		"",
		"### Beside the release before it",
		"",
		...besidePrevious(r.unlab, r.previous),
		"",
	].join("\n");
}

async function main(): Promise<number> {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			unkernel: { type: "string" },
			distro: { type: "string" },
			version: { type: "string" },
			commit: { type: "string" },
			out: { type: "string" },
			previous: { type: "string" },
		},
	});
	const [ours, theirs] = positionals;
	const { unkernel, distro, version, commit, out, previous } = values;
	if (!ours || !theirs || !unkernel || !distro || !version || !commit || !out)
		throw new Error(
			"usage: node scripts/kernel-report.ts <unlab-kernel.wasm> <upstream unkernel.wasm> [--previous <pinned unlab-kernel.wasm>] --unkernel <dir> --distro <file> --version <v> --commit <sha> --out <dir>",
		);
	const { smpKernelFromBundle } = (await import(pathToFileURL(join(unkernel, "js/core/kpatch.ts")).href)) as {
		smpKernelFromBundle: (bundle: Uint8Array) => Promise<Uint8Array<ArrayBuffer> | undefined>;
	};

	const bytes = { unlab: readFileSync(ours), upstream: readFileSync(theirs) };
	const pinned = previous ? { file: previous, bytes: readFileSync(previous) } : null;
	if (pinned && sha256(pinned.bytes) !== KERNEL.sha256) {
		console.error(`${pinned.file} is not the pinned kernel ${KERNEL.name}: run npm run distros.`);
		return 1;
	}
	const failures: string[] = [];
	for (const [cpus, kernel] of [
		["one-CPU", async (b: Uint8Array<ArrayBuffer>) => b],
		["multi-CPU", smpKernelFromBundle],
	] as const) {
		const [mine, upstream] = await Promise.all([kernel(bytes.unlab), kernel(bytes.upstream)]);
		if (!mine || !upstream) {
			failures.push(`The ${mine ? "upstream" : "unLAB"} bundle carries no ${cpus} kernel.`);
			continue;
		}
		for (const i of newImports(new WebAssembly.Module(mine), new WebAssembly.Module(upstream)))
			failures.push(`The unLAB ${cpus} kernel imports ${i}, and upstream's does not.`);
	}
	if (failures.length) {
		for (const f of failures) console.error(f);
		return 1;
	}

	const boots: { unlab: Boot[]; upstream: Boot[]; previous: Boot[] } = { unlab: [], upstream: [], previous: [] };
	for (let i = 0; i < BOOTS; i++) {
		boots.unlab.push(await boot(ours, distro, 1));
		boots.upstream.push(await boot(theirs, distro, 1));
		if (pinned) boots.previous.push(await boot(pinned.file, distro, 1));
	}
	const { cpus } = await boot(ours, distro, 2);
	const unlab = fileReport(ours, bytes.unlab, boots.unlab);
	const before = pinned && fileReport(pinned.file, pinned.bytes, boots.previous);
	const report: Report = {
		version,
		commit,
		unlab,
		upstream: fileReport(theirs, bytes.upstream, boots.upstream),
		identical: Buffer.compare(bytes.unlab, bytes.upstream) === 0,
		cpus,
		previous: before && { name: KERNEL.name, ...before, growth: growth(unlab, before) },
	};
	writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
	writeFileSync(join(out, "report.md"), markdown(report));
	process.stdout.write(markdown(report));
	if (cpus !== 2) {
		console.error(`With two CPUs the unLAB kernel's nproc printed ${cpus}.`);
		return 1;
	}
	return 0;
}

if (import.meta.main) process.exit(await main());
