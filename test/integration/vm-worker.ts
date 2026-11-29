// One machine, in its own thread: the page's session of src/runtime/vm-session.ts, on Node's kernel. A test
// can also run a script as root in it, which the page cannot.
import { parentPort, workerData } from "node:worker_threads";
import { CowDisk, createKernel, directBackend, ZeroBase } from "unkernel/node";
import { WebSocket } from "ws";
import { disksOf } from "../../src/model/index.ts";
import { execAsRoot } from "../../src/runtime/guest.ts";
import { MemoryDisk } from "../../src/runtime/image.ts";
import type { Channel } from "../../src/runtime/machine-link.ts";
import type { FromVm, ToVm } from "../../src/runtime/protocol.ts";
import { createVmSession } from "../../src/runtime/vm-session.ts";
import { LAB_ORIGIN } from "../../src/streams/index.ts";
import { kernelPath } from "../support/images.ts";
import { sshPrograms } from "../support/ssh-programs.ts";

export interface NodeVmData {
	/** Whether a gateway reaches the internet through the host's own sockets, in place of the package repositories alone. */
	readonly internet: boolean;
}

export interface ExecDone {
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

export type ToNodeVm = ToVm | { readonly type: "exec"; readonly id: number; readonly cmd: string };
export type FromNodeVm = FromVm | { readonly type: "ran"; readonly id: number; readonly result: ExecDone };

const port = parentPort;
if (!port) throw new Error("not a worker");
const say = (message: FromNodeVm, transfer: Transferable[] = []) =>
	port.postMessage(message, transfer as unknown as ArrayBuffer[]);
const data: NodeVmData = workerData;

const session = createVmSession({
	post: say,
	// The kernel is compiled in this thread, not handed over compiled: when threads that share one compiled
	// kernel end, Node 24 can abort the whole process (V8: Check failed: jit_page.has_value()). The root is the
	// image's own, and each extra disk is an empty one that nothing keeps.
	createKernel: (c, options) =>
		createKernel({
			...options,
			kernel: kernelPath(),
			distro: new MemoryDisk(c.image),
			disks: disksOf(c)
				.slice(1)
				.map(({ gib }) => new CowDisk(new ZeroBase(gib * 2 ** 30))),
		}),
	check() {},
	watch: () => () => {
		const done = Promise.reject(new Error("A machine in Node keeps no checkpoints."));
		return { done, giveUp: async () => {} };
	},
	// A browser says which page dials. Here the test does.
	dial: (url) => new WebSocket(url, { origin: LAB_ORIGIN }).on("error", () => {}) as unknown as Channel,
	programs: async () => sshPrograms(),
	internet: data.internet ? directBackend : undefined,
});

port.on("message", (m: ToNodeVm) => {
	if (m.type !== "exec") {
		session.handle(m);
		return;
	}
	const vm = session.ready();
	if (!vm) {
		say({ type: "ran", id: m.id, result: { exitCode: null, stdout: "", stderr: "It is not ready." } });
		return;
	}
	execAsRoot(vm, m.cmd).then(
		({ exitCode, stdout, stderr }) => say({ type: "ran", id: m.id, result: { exitCode, stdout, stderr } }),
		(error: unknown) => say({ type: "ran", id: m.id, result: { exitCode: null, stdout: "", stderr: String(error) } }),
	);
});
