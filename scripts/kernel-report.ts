// Check the unLAB kernel against upstream's own unkernel.wasm, then report on
// both: size, gzipped size, SHA-256, banner and boot time, and whether the two
// files are identical. It fails when the one-CPU kernel, or the multi-CPU one
// its bundle patches to, imports anything upstream's does not: wasm-ld turns an
// undefined symbol into an import, and the import traps when it is called.
//
//   node scripts/kernel-report.ts <unlab-kernel.wasm> <upstream unkernel.wasm>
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

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function fileReport(file: string, bytes: Uint8Array, boots: Boot[]): KernelFile {
	return {
		file,
		bytes: bytes.length,
		gzipBytes: gzipSync(bytes, { level: 9 }).length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		banner: boots[0].banner,
		bootMs: Math.round(median(boots.map((b) => b.ms))),
	};
}

function markdown(r: {
	version: string;
	commit: string;
	unlab: KernelFile;
	upstream: KernelFile;
	identical: boolean;
	cpus: number;
}): string {
	const n = (x: number) => x.toLocaleString("en-US");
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
		},
	});
	const [ours, theirs] = positionals;
	const { unkernel, distro, version, commit, out } = values;
	if (!ours || !theirs || !unkernel || !distro || !version || !commit || !out)
		throw new Error(
			"usage: node scripts/kernel-report.ts <unlab-kernel.wasm> <upstream unkernel.wasm> --unkernel <dir> --distro <file> --version <v> --commit <sha> --out <dir>",
		);
	const { smpKernelFromBundle } = (await import(pathToFileURL(join(unkernel, "js/core/kpatch.ts")).href)) as {
		smpKernelFromBundle: (bundle: Uint8Array) => Promise<Uint8Array<ArrayBuffer> | undefined>;
	};

	const bytes = { unlab: readFileSync(ours), upstream: readFileSync(theirs) };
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

	const boots: { unlab: Boot[]; upstream: Boot[] } = { unlab: [], upstream: [] };
	for (let i = 0; i < BOOTS; i++) {
		boots.unlab.push(await boot(ours, distro, 1));
		boots.upstream.push(await boot(theirs, distro, 1));
	}
	const { cpus } = await boot(ours, distro, 2);
	const report = {
		version,
		commit,
		unlab: fileReport(ours, bytes.unlab, boots.unlab),
		upstream: fileReport(theirs, bytes.upstream, boots.upstream),
		identical: Buffer.compare(bytes.unlab, bytes.upstream) === 0,
		cpus,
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
