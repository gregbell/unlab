// One Linux machine, alone in its thread: the session of vm-session.ts on the
// browser's kernel, with its disks kept in the browser's storage.

import { CowDisk, createKernel } from "unkernel";
import { disksOf } from "../model/index.ts";
import { rootStore, scopeWorker, workerScope } from "./disk-stores.ts";
import { keepSaved, openExtraDisk } from "./extra-disk.ts";
import { MemoryDisk } from "./image.ts";
import { copyLive, watchable } from "./live-copy.ts";
import type { Channel } from "./machine-link.ts";
import type { FromVm, ToVm } from "./protocol.ts";
import { storageFailure } from "./shortage.ts";
import { fetchSshPrograms } from "./ssh-server.ts";
import { createVmSession } from "./vm-session.ts";

// The kernel runs each CPU after the first in a worker of this one, and ends those workers itself when it
// exits. Chromium keeps a worker that is ended before it has heard that a worker of its own has gone: both
// threads stay, and the machine's memory with them, for as long as the page does. The page ends this worker
// just after the kernel exits, so no worker is ended from here, and each goes with this one.
// .audit/phase2/worker-leak/cause.md has the order of events and a page that shows it without a kernel.
if (typeof Worker === "function") Worker.prototype.terminate = () => {};

/** The extra disks the kernel was given, which are saved every second once it has booted. */
let extras: CowDisk[] = [];

const session = createVmSession({
	post: (m: FromVm, transfer: Transferable[] = []) => self.postMessage(m, transfer),
	async createKernel(c, options, unsaved) {
		const [root, ...extra] = disksOf(c);
		extras = await Promise.all(
			extra.map(({ device, gib }, i) =>
				openExtraDisk({ n: c.n, set: c.set, k: i + 1, gib, onError: (error) => unsaved(device, error) }).catch(
					(error: unknown) => {
						throw new Error(storageFailure(c.name, device, error));
					},
				),
			),
		);
		return createKernel({
			...options,
			kernel: c.kernel,
			distro: new MemoryDisk(c.image),
			disks: [
				{ kind: "data", template: "bundled", name: rootStore(c.n, c.set, workerScope()), size: root.gib * 2 ** 30 },
				...extras,
			],
			// The extra disks report their own.
			onDiskError: (_, error) => unsaved(root.device, error),
			memoryFallbackMiB: [],
		});
	},
	check(vm, c) {
		if (vm.stats().cpus !== (c.cpus ?? 1))
			throw new Error(`Requested ${c.cpus} CPUs but the browser started ${vm.stats().cpus}.`);
		const [, ...attached] = vm.kernel.block.disks;
		for (const [i, { device }] of disksOf(c).entries()) {
			const disk = attached[i];
			if (disk?.persistent) continue;
			const notice = disk instanceof CowDisk ? disk.notice : undefined;
			throw new Error(storageFailure(c.name, device, notice ?? "it is not kept"));
		}
		keepSaved(extras);
	},
	watch(kept) {
		const disks = watchable(kept);
		return (copy, settle, progress) => copyLive(copy, disks, settle, progress);
	},
	dial: (url) => new WebSocket(url) as Channel,
	programs: fetchSshPrograms,
});

let temporary = false;
self.addEventListener("message", ({ data }: MessageEvent<ToVm | { type: "scope"; id: string }>) => {
	if (data.type === "scope") {
		scopeWorker(data.id);
		temporary = true;
		return;
	}
	if (temporary && (data.type === "link" || data.type === "share-ssh")) return;
	session.handle(data);
});
