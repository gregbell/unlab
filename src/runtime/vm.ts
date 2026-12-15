// One boot attempt of one machine: a worker, and the translation between its
// wire protocol and typed calls. The protocol does not leave this file. A Vm
// keeps no lifecycle state; it reports, stamped with the attempt it was started
// for, and whoever listens decides what a report means.

import type { FileOutcome, GuestFile } from "../commands/index.ts";
import {
	type BootConfig,
	type DiskCopy,
	type HostEntry,
	type MachineName,
	type Next,
	type NicNo,
	nicMac,
	SHUTDOWN_MS,
	type StopHow,
} from "../model/index.ts";
import { NICS } from "../net/index.ts";
import type { KernelLoader } from "./kernel.ts";
import type { LinkTarget } from "./machine-link.ts";
import { SYNC_MS } from "./power.ts";
import type { CopyReport, FromVm, ShellReply, ShellResult, ToVm, VmConfig } from "./protocol.ts";

/** A kernel parked in Atomics.wait may never see `stop`, so the thread is dropped this long after asking. */
export const STOP_GRACE_MS = 250;
/** How long a worker has to save its disks. One that does not answer is dropped. */
export const SAVE_MS = 15_000;
/** What a console or a shell starts at, until its screen has been measured. */
export const DEFAULT_TTY_SIZE = { cols: 100, rows: 30 } as const;

export interface VmRef {
	readonly machine: MachineName;
	readonly attempt: number;
}

/** The console, or a shell's pty by the number it was opened with. */
export type Tty = "console" | number;

export interface VmSink {
	stage(vm: VmRef, stage: string): void;
	/** `bootMs` runs from the start of the attempt, image fetch included. */
	ready(vm: VmRef, bootMs: number): void;
	/** One sentence, as the runtime gave it. Reported at most once. */
	failed(vm: VmRef, reason: string): void;
	/** The guest shut down. */
	halted(vm: VmRef, next: Next): void;
	/** A NIC is gone from the running guest. One sentence. */
	nicLost(vm: VmRef, nic: NicNo, reason: string): void;
	/** How the copy of the guest's disks that `checkpoint` asked for goes. */
	copied(vm: VmRef, report: CopyReport): void;
	/** What became of a file that `writeFile` was given, by the id it was given with. */
	wrote(vm: VmRef, id: number, outcome: FileOutcome): void;
	/** A frame one of the guest's NICs put on the wire. */
	frame(vm: VmRef, nic: NicNo, frame: Uint8Array): void;
	consoleBytes(vm: VmRef, bytes: Uint8Array): void;
	ptyOpened(vm: VmRef, pty: number): void;
	ptyBytes(vm: VmRef, pty: number, bytes: Uint8Array): void;
	/** `lost` when the guest took the shell away, as it does when it goes down. */
	ptyExited(vm: VmRef, pty: number, lost: boolean): void;
}

export interface Vm {
	write(tty: Tty, data: string): void;
	resize(tty: Tty, cols: number, rows: number): void;
	openPty(pty: number, cols: number, rows: number): void;
	closePty(pty: number): void;
	/** Give the guest a new host table. */
	reconfigure(hosts: readonly HostEntry[]): void;
	exerciseShell(code: string, signal: AbortSignal): Promise<ShellResult>;
	shareSsh(port: MessagePort): void;
	/** Link the machine with a CLI, or unlink it. */
	link(target: LinkTarget | null): void;
	/** A frame from the switch, into one of the guest's NICs. */
	deliver(nic: NicNo, frame: Uint8Array): void;
	/** Copy the guest's disks as they are now, while it runs. One at a time. */
	checkpoint(copy: DiskCopy): void;
	/** Put a file in the guest. Files are written in the order they were given. */
	writeFile(id: number, file: GuestFile): void;
	/** Take a file out of the guest, once every file given before it is written. */
	removeFile(path: string): void;
	/**
	 * Stop the guest as `how` says, then drop its thread. Every call returns the
	 * same promise, and `drop` hurries one that waits. It resolves with whether
	 * the guest shut down and every disk was saved.
	 */
	stop(how: StopHow): Promise<boolean>;
}

export interface VmBoot {
	readonly machine: MachineName;
	readonly attempt: number;
	readonly config: BootConfig;
	/** The console's size when the kernel starts. */
	readonly cols: number;
	readonly rows: number;
	/** Shared by every machine on the same image. */
	readonly image: Promise<ArrayBufferLike>;
	/** The machine's last attempt has let go of its disks. */
	readonly released: Promise<unknown>;
	/** This boot's prompt token. */
	readonly promptToken: string;
}

export interface WorkerLike {
	postMessage(message: ToVm, transfer: Transferable[]): void;
	terminate(): void;
}

export interface WorkerEvents {
	message(message: FromVm): void;
	/** The thread itself failed: a script error, or it could not start. */
	error(reason: string): void;
}

export interface VmDeps {
	createWorker(name: MachineName, on: WorkerEvents): WorkerLike;
	/** Shared by every machine. Rejects, never throws. */
	readonly kernel: KernelLoader;
	/** Run fn once, ms from now. Returns a function that cancels it. */
	after(ms: number, fn: () => void): () => void;
	now(): number;
}

export type StartVm = (boot: VmBoot, sink: VmSink) => Vm;

export function startVm(boot: VmBoot, sink: VmSink, deps: VmDeps): Vm {
	const ref: VmRef = { machine: boot.machine, attempt: boot.attempt };
	const { identity, spec } = boot.config;
	const startedAt = deps.now();
	// Set by the first failure and by a drop: after either, the attempt has nothing more to say but that its disks are released.
	let over = false;
	let dropped = false;
	/** The thread failed, so there may be no one to answer. */
	let crashed = false;
	let stopped: PromiseWithResolvers<boolean> | undefined;
	const cancelTimers: (() => void)[] = [];

	let ended = false;
	const end = (clean: boolean) => {
		if (ended) return;
		ended = true;
		for (const cancel of cancelTimers.splice(0)) cancel();
		worker.terminate();
		stopped?.resolve(clean);
	};

	const fail = (reason: string) => {
		if (over) return;
		over = true;
		sink.failed(ref, reason);
	};

	const worker = deps.createWorker(boot.machine, {
		message(m) {
			if (m.type === "released") {
				if (!dropped) end(m.clean);
				return;
			}
			if (over) return;
			switch (m.type) {
				case "stage":
					if (m.stage !== "log") sink.stage(ref, m.stage);
					return;
				case "booted":
					sink.stage(ref, "configuring");
					return;
				case "ready":
					sink.ready(ref, Math.round(deps.now() - startedAt));
					return;
				case "frame":
					sink.frame(ref, m.nic, m.frame);
					return;
				case "console":
					sink.consoleBytes(ref, m.bytes);
					return;
				case "pty-ready":
					sink.ptyOpened(ref, m.sid);
					return;
				case "pty-output":
					sink.ptyBytes(ref, m.sid, m.bytes);
					return;
				case "pty-exit":
					sink.ptyExited(ref, m.sid, m.lost);
					return;
				case "copy":
					sink.copied(ref, m.report);
					return;
				case "wrote":
					sink.wrote(ref, m.id, m.outcome);
					return;
				case "nic-lost":
					sink.nicLost(ref, m.nic, m.reason);
					return;
				case "halted":
					sink.halted(ref, m.next);
					return;
				case "exited":
					fail(m.reason || `The guest exited with code ${m.code}.`);
					return;
				case "error":
					if (m.fatal) fail(m.message);
					else console.warn(`${ref.machine}: ${m.message}`);
					return;
				default:
					m satisfies never;
			}
		},
		error(reason) {
			crashed = true;
			fail(reason);
		},
	});

	const post = (m: ToVm, transfer: Transferable[] = []) => worker.postMessage(m, transfer);

	const cfg: Omit<VmConfig, "image" | "kernel"> = {
		n: identity.n,
		name: identity.name,
		macs: NICS.slice(0, spec.nics.length).map((nic) => nicMac(identity.n, nic)),
		addresses: spec.nics.map((nic) => nic.address),
		memoryMiB: spec.memMiB,
		cpus: spec.cpus ?? 1,
		disks: spec.disks,
		set: boot.config.set,
		hosts: boot.config.hosts,
		gateway: spec.gateway,
		cols: boot.cols,
		rows: boot.rows,
		promptToken: boot.promptToken,
	};

	sink.stage(ref, "fetching image");
	Promise.all([boot.image, deps.kernel((spec.cpus ?? 1) > 1), boot.released]).then(
		([image, kernel]) => {
			if (!over) post({ type: "boot", cfg: { ...cfg, image, kernel } });
		},
		(e: unknown) => fail(e instanceof Error ? e.message : String(e)),
	);

	return {
		write(tty, data) {
			post(tty === "console" ? { type: "input", data } : { type: "pty-data", sid: tty, data });
		},
		resize(tty, cols, rows) {
			post(tty === "console" ? { type: "resize", cols, rows } : { type: "pty-resize", sid: tty, cols, rows });
		},
		openPty(pty, cols, rows) {
			post({ type: "pty-open", spec: { sid: pty, cols, rows } });
		},
		closePty(pty) {
			post({ type: "pty-close", sid: pty });
		},
		reconfigure(hosts) {
			post({ type: "reconfigure", name: identity.name, hosts });
		},
		async exerciseShell(code, signal) {
			signal.throwIfAborted();
			const { port1, port2 } = new MessageChannel();
			const answer = Promise.withResolvers<ShellResult>();
			const abort = () => {
				port1.postMessage("abort");
				answer.reject(signal.reason);
			};
			port1.onmessage = ({ data }: MessageEvent<ShellReply>) => {
				if ("error" in data) answer.reject(new Error(data.error));
				else answer.resolve(data);
			};
			signal.addEventListener("abort", abort, { once: true });
			try {
				post({ type: "exercise-shell", code, port: port2 }, [port2]);
				return await answer.promise;
			} finally {
				port1.close();
				signal.removeEventListener("abort", abort);
			}
		},
		shareSsh(port) {
			post({ type: "share-ssh", port }, [port]);
		},
		link(target) {
			post({ type: "link", target });
		},
		deliver(nic, frame) {
			// The switch shares one frame with every port of a flood, so the
			// bytes are copied before the buffer is transferred away.
			const copy = frame.slice();
			post({ type: "frame", nic, frame: copy }, [copy.buffer]);
		},
		checkpoint(copy) {
			post({ type: "checkpoint", copy });
		},
		writeFile(id, file) {
			post({ type: "write", id, name: identity.name, file });
		},
		removeFile(path) {
			post({ type: "remove", path });
		},
		stop(how) {
			const first = !stopped;
			stopped ??= Promise.withResolvers();
			if (how === "drop") {
				if (!dropped) {
					dropped = over = true;
					post({ type: "stop" });
					cancelTimers.push(deps.after(STOP_GRACE_MS, () => end(false)));
				}
			} else if (first) {
				post({ type: "release", how });
				const save = crashed ? STOP_GRACE_MS : SAVE_MS;
				cancelTimers.push(deps.after(how === "save" ? save : SHUTDOWN_MS + SYNC_MS + save, () => end(false)));
			}
			return stopped.promise;
		},
	};
}
