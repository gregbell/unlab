import { describe, expect, it } from "vitest";
import { newImports } from "./kernel-report.ts";

function importing(...names: string[]): WebAssembly.Module {
	const name = (s: string) => [s.length, ...new TextEncoder().encode(s)];
	const section = (id: number, body: number[]) => [id, body.length, ...body];
	const types = section(1, [1, 0x60, 0, 0]);
	const imports = section(2, [names.length, ...names.flatMap((n) => [...name("env"), ...name(n), 0, 0])]);
	return new WebAssembly.Module(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...types, ...imports]));
}

describe("newImports", () => {
	it("names a function the kernel imports and upstream's does not", () => {
		expect(newImports(importing("wasm_halt", "nf_hook"), importing("wasm_halt"))).toEqual(["env.nf_hook (function)"]);
	});

	it("finds nothing when upstream's kernel imports all the same functions", () => {
		expect(newImports(importing("wasm_halt"), importing("wasm_halt", "wasm_cpu_start"))).toEqual([]);
	});
});
