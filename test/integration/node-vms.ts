// Machines as the page's runtime starts them, through startVm and its wire protocol, with each worker a
// Node thread that runs the page's session on Node's kernel.

import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { MachineName } from "../../src/model/index.ts";
import type { KernelLoader } from "../../src/runtime/kernel.ts";
import { type StartVm, startVm } from "../../src/runtime/vm.ts";
import { imagePath } from "../support/images.ts";
import type { ExecDone, FromNodeVm, NodeVmData, ToNodeVm } from "./vm-worker.ts";

/** What startVm hands each worker as its kernel: an empty module, since a worker in Node compiles its own. */
const NO_KERNEL = new WebAssembly.Module(Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00));
const nodeKernel: KernelLoader = () => Promise.resolve(NO_KERNEL);

const images = new Map<string, ArrayBufferLike>();

/** An image's bytes, read once in each test file and shared with every machine, as the page shares them. */
export function imageBytes(name: string): Promise<ArrayBufferLike> {
	let found = images.get(name);
	if (!found) {
		const file = readFileSync(imagePath(name));
		const shared = new Uint8Array(new SharedArrayBuffer(file.length));
		shared.set(file);
		found = shared.buffer;
		images.set(name, found);
	}
	return Promise.resolve(found);
}

export interface NodeVms {
	readonly startVm: StartVm;
	/** Runs a shell script as root in the machine's latest worker, once its guest is ready. */
	exec(machine: MachineName, cmd: string): Promise<ExecDone>;
	/** Ends every worker. */
	stop(): Promise<void>;
}

/** `internet` says whether a machine's gateway reaches the internet through the host's sockets, or only the package repositories. */
export function nodeVms(internet: (machine: MachineName) => boolean = () => false): NodeVms {
	const workers: Worker[] = [];
	const execs = new Map<MachineName, (cmd: string) => Promise<ExecDone>>();

	const startNodeVm: StartVm = (boot, sink) =>
		startVm(boot, sink, {
			createWorker(machine, on) {
				const data: NodeVmData = { internet: internet(machine) };
				const worker = new Worker(new URL("./vm-worker.ts", import.meta.url), { workerData: data });
				workers.push(worker);
				const post = (m: ToNodeVm, transfer: Transferable[] = []) =>
					worker.postMessage(m, transfer as unknown as ArrayBuffer[]);
				const pending = new Map<number, (done: ExecDone) => void>();
				let calls = 0;
				execs.set(
					machine,
					(cmd) =>
						new Promise((resolve) => {
							const id = ++calls;
							pending.set(id, resolve);
							post({ type: "exec", id, cmd });
						}),
				);
				worker.on("message", (m: FromNodeVm) => {
					if (m.type !== "ran") {
						on.message(m);
						return;
					}
					pending.get(m.id)?.(m.result);
					pending.delete(m.id);
				});
				worker.on("error", (error) => on.error(String(error)));
				return { postMessage: post, terminate: () => void worker.terminate() };
			},
			kernel: nodeKernel,
			after(ms, fn) {
				const id = setTimeout(fn, ms);
				return () => clearTimeout(id);
			},
			now: () => performance.now(),
		});

	return {
		startVm: startNodeVm,
		exec(machine, cmd) {
			const exec = execs.get(machine);
			return exec ? exec(cmd) : Promise.reject(new Error(`${machine} has no worker.`));
		},
		async stop() {
			await Promise.all(workers.map((worker) => worker.terminate()));
		},
	};
}
