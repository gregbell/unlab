import { afterEach, describe, expect, test, vi } from "vitest";
import { kernelSource } from "./kernel.ts";

/** The smallest valid module: an empty one. */
const EMPTY = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
const PIN = {
	name: "kernel-1",
	file: "unlab-kernel.wasm",
	size: 8,
	sha256: "93a44bbb96c751218e4c00d479e4c14358122a389acca16205b1e4d0dc5f9476",
};

function serve(respond: (url: string) => Response) {
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (url: string) => {
		asked.push(url);
		return respond(url);
	});
	return asked;
}

const kernelFile = () => new Response(EMPTY.slice());

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("kernelSource", () => {
	test("machines share one fetch, and those with as many CPUs one compiled kernel", async () => {
		const asked = serve(kernelFile);
		const compile = vi.spyOn(WebAssembly, "compile");
		const kernel = kernelSource(PIN, "once/");

		const [a, b] = await Promise.all([kernel(false), kernel(false)]);
		expect(a).toBeInstanceOf(WebAssembly.Module);
		expect(b).toBe(a);
		expect(compile).toHaveBeenCalledTimes(1);

		const smp = await kernel(true);
		expect(await kernel(true)).toBe(smp);
		expect(compile).toHaveBeenCalledTimes(2);
		expect(asked).toEqual(["once/unlab-kernel.wasm"]);
	});

	test("a kernel that does not download fails with a sentence naming it, and is tried again next time", async () => {
		let up = false;
		const asked = serve(() => (up ? kernelFile() : new Response("", { status: 404 })));
		const kernel = kernelSource(PIN, "retry/");
		await expect(kernel(false)).rejects.toThrow("The unLAB kernel kernel-1 did not download: HTTP 404.");

		up = true;
		expect(await kernel(false)).toBeInstanceOf(WebAssembly.Module);
		expect(asked).toEqual(["retry/unlab-kernel.wasm", "retry/unlab-kernel.wasm"]);
	});

	test("a kernel of another size is not booted", async () => {
		serve(() => new Response(EMPTY.slice(0, 4)));
		await expect(kernelSource(PIN)(false)).rejects.toThrow(
			"The unLAB kernel kernel-1 is not the pinned file: it is 4 bytes, and the pin is 8.",
		);
	});

	test("a kernel of the pinned size with other bytes is not booted", async () => {
		const compile = vi.spyOn(WebAssembly, "compile");
		serve(() => new Response(Uint8Array.of(0, 0x61, 0x73, 0x6d, 2, 0, 0, 0)));
		await expect(kernelSource(PIN)(false)).rejects.toThrow(
			"The unLAB kernel kernel-1 is not the pinned file: its SHA-256 is 593ab0b4d166fc4aa2d6956ea38019e2c575134f8139b0a18235f7abd595103f, and the pin is 93a44bbb96c751218e4c00d479e4c14358122a389acca16205b1e4d0dc5f9476.",
		);
		expect(compile).not.toHaveBeenCalled();
	});
});
