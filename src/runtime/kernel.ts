// The unLAB kernel, fetched, checked and compiled once for every machine.
//
// The page fetches the pinned file a single time and compiles it once for
// machines of one CPU and once for machines of several, whose kernel unkernel
// derives from the same file. A compiled module crosses to a worker as it is,
// so no machine compiles it again, and none loads the kernel bundled in the
// unkernel package.

import { loadKernelModule } from "unkernel";

/** The manifest's pin of the kernel that every machine boots. */
export interface KernelPin {
	/** Its release, such as kernel-1. */
	readonly name: string;
	readonly file: string;
	readonly size: number;
	readonly sha256: string;
}

/**
 * The compiled kernel for a machine of one CPU, or of several (`smp`). A
 * failure rejects with one sentence that names the kernel, which becomes the
 * machine's failure reason, and is tried again by the next machine.
 */
export type KernelLoader = (smp: boolean) => Promise<WebAssembly.Module>;

export function kernelSource(pin: KernelPin, base = "distros/"): KernelLoader {
	const kernel = `The unLAB kernel ${pin.name}`;
	let bytes: Promise<ArrayBuffer> | undefined;
	const modules = new Map<boolean, Promise<WebAssembly.Module>>();

	const checked = (): Promise<ArrayBuffer> => {
		if (bytes) return bytes;
		const p = fetchChecked(`${base}${pin.file}`, pin, kernel);
		bytes = p;
		p.catch(() => {
			if (bytes === p) bytes = undefined;
		});
		return p;
	};

	return (smp) => {
		const found = modules.get(smp);
		if (found) return found;
		const p = checked().then((buf) =>
			loadKernelModule(buf, { smp }).catch((e: unknown) => {
				throw new Error(sentence(`${kernel} did not compile: ${reason(e)}`));
			}),
		);
		modules.set(smp, p);
		p.catch(() => {
			if (modules.get(smp) === p) modules.delete(smp);
		});
		return p;
	};
}

// A plain ArrayBuffer: crypto.subtle.digest and WebAssembly.compile refuse a view of a SharedArrayBuffer.
async function fetchChecked(url: string, pin: KernelPin, kernel: string): Promise<ArrayBuffer> {
	let buf: ArrayBuffer;
	try {
		const res = await fetch(url);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		buf = await res.arrayBuffer();
	} catch (e) {
		throw new Error(sentence(`${kernel} did not download: ${reason(e)}`));
	}
	const wrong = (what: string) => new Error(sentence(`${kernel} is not the pinned file: ${what}`));
	if (buf.byteLength !== pin.size) throw wrong(`it is ${buf.byteLength} bytes, and the pin is ${pin.size}`);
	const sum = hex(await crypto.subtle.digest("SHA-256", buf));
	if (sum !== pin.sha256) throw wrong(`its SHA-256 is ${sum}, and the pin is ${pin.sha256}`);
	return buf;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const hex = (digest: ArrayBuffer) =>
	Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
