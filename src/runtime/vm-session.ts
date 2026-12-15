// One Linux machine's session in its thread: boot, set-up, the console and its
// shells, files, checkpoints and release, driven by ToVm and reported as FromVm.
//
// Frames a NIC sends go to the page's switch and reach the other machines at
// layer 2. eth0 also reaches a NetStack that handles DHCP, DNS and the
// supported package repositories.
//
// Terminals come in two kinds. The kernel console (one per machine) carries
// the boot log and a shell. Beyond that each tab opens its own pty through
// vm.spawn(), so a machine can have several independent shells.
//
// The page's worker and the Node tests' run this same session. What differs
// between them, the kernel's disks, the CLI's socket and where a gateway
// leads, is the host's.

import {
	BootError,
	CowDisk,
	type CreateKernelOptions,
	type KernelInstance,
	type NetBackend,
	NetStack,
	type Pty,
} from "unkernel";
import { type Device, type DiskCopy, SHUTDOWN_MS } from "../model/index.ts";
import { defaultName } from "../net/index.ts";
import { exerciseShell } from "./exercise-shell.ts";
import { GatewayBackend } from "./gateway.ts";
import { execAsRoot, hostsScript, setupScript } from "./guest.ts";
import type { LiveCopy } from "./live-copy.ts";
import { type Channel, type LinkTarget, MachineLink } from "./machine-link.ts";
import { MachineNics } from "./machine-nics.ts";
import { alpinePackageSetup, packageBackend } from "./package-repositories.ts";
import { PingingGateway } from "./ping.ts";
import { nextOf, saveDisks, shutDown, syncGuest } from "./power.ts";
import type { FromVm, PtySpec, ToVm, VmConfig } from "./protocol.ts";
import { shareGuestSsh } from "./shared-ssh.ts";
import { createShellTracker } from "./shell-tracker.ts";
import { copyFailure, memoryShortage, storageFailure } from "./shortage.ts";
import type { SshPrograms } from "./ssh-server.ts";
import { writeFile } from "./write-file.ts";

/** What the session tells the kernel whatever the host. */
export type KernelOptions = Required<
	Pick<CreateKernelOptions, "net" | "memoryMiB" | "consoleSize" | "onProgress" | "log">
> &
	Pick<CreateKernelOptions, "cpus">;

/** Copies the guest's disks as they are once `settle` has resolved, while the guest runs. */
export type CopyDisks = (copy: DiskCopy, settle: () => Promise<void>, progress: (percent: number) => void) => LiveCopy;

export interface VmHost {
	post(m: FromVm, transfer?: Transferable[]): void;
	/**
	 * The kernel that the config asks for, on its disks. `unsaved` reports a
	 * disk that could not keep what was written. Rejects with one sentence.
	 */
	createKernel(
		c: VmConfig,
		options: KernelOptions,
		unsaved: (device: Device, error: unknown) => void,
	): Promise<KernelInstance>;
	/** Throws one sentence when the kernel is not what the config asked for. */
	check(vm: KernelInstance, c: VmConfig): void;
	/** From here on its kept disks can be copied while the guest runs. */
	watch(kept: readonly CowDisk[]): CopyDisks;
	dial(url: string): Channel;
	programs(from: string): Promise<SshPrograms>;
	/** What a gateway reaches in place of the package repositories. Left out, only those. */
	readonly internet?: () => NetBackend;
}

export interface VmSession {
	handle(m: ToVm): void;
	/** The guest, once it is ready. */
	ready(): KernelInstance | undefined;
}

type Queued = Exclude<ToVm, { type: "boot" | "frame" | "link" | "release" }>;

/** A guest that goes down ends what it runs first: how long before its kernel, when nothing much is left to write. */
const GOING_DOWN_MS = 5000;

export function createVmSession(host: VmHost): VmSession {
	const { post } = host;
	const fail = (message: string, fatal: boolean) => post({ type: "error", message, fatal });

	let vm: KernelInstance | undefined;
	let copyDisks: CopyDisks | undefined;
	let stopSharing: (() => void) | undefined;
	let copying: LiveCopy | undefined;
	/** Once the kernel has ended and its disks are saved. Whether they were. */
	let saved: Promise<boolean> | undefined;
	/** Settled once the kernel has opened (or failed to), so release() does not race disk open. */
	let kernelOpened: Promise<void> | undefined;
	/** release() was asked while booting or running. */
	let releasing = false;
	/** The kernel has ended. */
	let over = false;
	let nics: MachineNics | undefined;
	let link: MachineLink | undefined;
	/** Where the CLI is, when the page said so before this machine was told what it is. */
	let linkTarget: LinkTarget | null = null;
	/** Shells opened beside the console, by session id. */
	const ptys = new Map<number, Pty>();
	/** Messages that arrive while the kernel is still booting. */
	const queued: Queued[] = [];
	let booting = true;
	/** Host tables and files, in the order they came: two of them can be for the same file. */
	let filesWritten = Promise.resolve();
	// A staged notebook source is ordered behind the latest host update. Its
	// write acknowledgement must never imply readiness after a failed update.
	let hostsFailure: string | undefined;

	function handle(m: ToVm): void {
		if (m.type === "boot") {
			void boot(m.cfg);
			return;
		}
		if (m.type === "frame") {
			// Never queued: a NIC whose driver is not up yet drops frames, as a real one does.
			nics?.deliver(m.nic, m.frame);
			return;
		}
		if (m.type === "link") {
			linkTarget = m.target;
			link?.link(m.target);
			return;
		}
		if (m.type === "release") {
			void release(m.how);
			return;
		}
		if (booting) {
			queued.push(m);
			return;
		}
		run(m);
	}

	async function release(how: Extract<ToVm, { type: "release" }>["how"]): Promise<void> {
		releasing = true;
		stopSharing?.();
		await kernelOpened;
		let clean = true;
		if (vm) {
			if (how !== "save") clean = await shutDown(vm, how, SHUTDOWN_MS);
			// Ends nothing when the guest has shut down.
			void vm.stop({ code: 0, reason: "powered off" });
			clean = (await saved) === true && clean;
		}
		post({ type: "released", clean });
	}

	function run(m: Queued): void {
		if (!vm) return;
		switch (m.type) {
			case "exercise-shell": {
				const cancel = new AbortController();
				m.port.onmessage = () => cancel.abort();
				void exerciseShell(vm, m.code, cancel.signal)
					.then(
						(result) => m.port.postMessage(result),
						(error: unknown) => m.port.postMessage({ error: error instanceof Error ? error.message : String(error) }),
					)
					.finally(() => m.port.close());
				return;
			}
			case "share-ssh":
				stopSharing?.();
				stopSharing = shareGuestSsh(vm, m.port);
				return;
			case "input":
				vm.write(m.data);
				return;
			case "resize":
				vm.resize(m.cols, m.rows);
				return;
			case "reconfigure":
				filesWritten = filesWritten
					.then(() => reconfigure(m))
					.catch((error: unknown) => {
						hostsFailure = `reconfigure: ${error instanceof Error ? error.message : String(error)}`;
						fail(hostsFailure, false);
					});
				return;
			case "write": {
				const guest = vm;
				const { id, name, file } = m;
				filesWritten = filesWritten.then(async () => {
					if (file.notebook && hostsFailure)
						post({ type: "wrote", id, outcome: { kind: "refused", reason: hostsFailure } });
					else post({ type: "wrote", id, outcome: await writeFile(guest, name, file) });
				});
				return;
			}
			case "pty-open":
				void openPty(m.spec);
				return;
			case "pty-data":
				// Ordered with other writes on this pty; a rejection means it ended.
				void ptys
					.get(m.sid)
					?.write(m.data)
					.catch(() => {});
				return;
			case "pty-resize":
				ptys.get(m.sid)?.resize(m.cols, m.rows);
				return;
			case "pty-close":
				void ptys.get(m.sid)?.kill();
				ptys.delete(m.sid);
				return;
			case "checkpoint":
				void checkpoint(m.copy);
				return;
			case "stop":
				stopSharing?.();
				for (const p of ptys.values()) void p.kill();
				ptys.clear();
				vm.stop({ code: 0, reason: "powered off" });
				return;
		}
	}

	async function reconfigure(m: Extract<ToVm, { type: "reconfigure" }>): Promise<void> {
		if (!vm) return;
		const r = await execAsRoot(vm, hostsScript({ hostname: m.name, hosts: m.hosts }));
		hostsFailure = r.exitCode === 0 ? undefined : `reconfigure: ${String(r.stderr).trim()}`;
		if (hostsFailure) fail(hostsFailure, false);
	}

	async function checkpoint(copy: DiskCopy): Promise<void> {
		if (!vm || !copyDisks || over) return;
		const guest = vm;
		const running = copyDisks(
			copy,
			() => syncGuest(guest),
			(percent) => post({ type: "copy", report: { kind: "progress", percent } }),
		);
		copying = running;
		try {
			post({ type: "copy", report: { kind: "done", bytes: await running.done } });
		} catch (error) {
			post({ type: "copy", report: { kind: "failed", reason: copyFailure(copy, "save", error) } });
		}
		copying = undefined;
	}

	/**
	 * A shell on its own pty (/dev/pts/N), independent of the kernel console, so
	 * one machine can have several terminals open at once. The guest's default
	 * login shell and user are used, as the console's are.
	 */
	async function openPty(spec: PtySpec): Promise<void> {
		if (!vm) return;
		let pty: Pty;
		try {
			pty = await vm.spawn(undefined, undefined, {
				pty: true,
				cols: spec.cols,
				rows: spec.rows,
				term: "xterm-256color",
			});
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			post({ type: "pty-exit", sid: spec.sid, code: null, reason, lost: false });
			return;
		}
		ptys.set(spec.sid, pty);
		post({ type: "pty-ready", sid: spec.sid, pid: pty.pid, pts: pty.pts });

		// A pull stream: vsock credit follows what is read, so keep reading or the
		// guest blocks once its window is full.
		void (async () => {
			const reader = pty.output.getReader();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					const copy = value.slice();
					post({ type: "pty-output", sid: spec.sid, bytes: copy }, [copy.buffer]);
				}
			} catch {
				// Whatever went wrong is reported through `ended` below.
			}
		})();

		try {
			const end = await pty.ended;
			post({
				type: "pty-exit",
				sid: spec.sid,
				code: end.type === "exit" ? end.code : null,
				reason: end.type === "exit" ? "" : end.type === "signal" ? `signal ${end.signal}` : end.type,
				lost: end.type === "lost",
			});
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			post({ type: "pty-exit", sid: spec.sid, code: null, reason, lost: true });
		}
		ptys.delete(spec.sid);
	}

	async function boot(c: VmConfig): Promise<void> {
		const t0 = performance.now();

		// The gateway is a NetStack of its own, told the same MAC as eth0 so its
		// DHCP lease and ARP replies are addressed to this machine.
		const backend = c.gateway && !host.internet ? new GatewayBackend(packageBackend()) : undefined;
		const reach = c.gateway ? (backend ?? host.internet?.()) : undefined;
		const stack = reach && new NetStack({ mac: c.macs[0], backend: reach });
		const gateway = stack && backend ? new PingingGateway(stack, (to) => backend.echo(to)) : stack;
		link = new MachineLink({ n: c.n, name: c.name, gateway: backend, dial: host.dial, programs: host.programs });
		link.link(linkTarget);

		nics = new MachineNics({
			macs: c.macs,
			gateway,
			// A right-sized copy already, so transferring it costs nothing further.
			toSwitch: (nic, frame) => post({ type: "frame", nic, frame }, [frame.buffer]),
			lost: (nic, reason) => {
				setTimeout(() => {
					if (!over) post({ type: "nic-lost", nic, reason });
				}, GOING_DOWN_MS);
			},
		});

		const open = Promise.withResolvers<void>();
		kernelOpened = open.promise;
		try {
			post({ type: "stage", stage: "download" });
			vm = await host.createKernel(
				c,
				{
					net: nics.eth0,
					memoryMiB: c.memoryMiB,
					cpus: c.cpus,
					consoleSize: { cols: c.cols, rows: c.rows },
					onProgress: (p) => post({ type: "stage", stage: p.stage }),
					log: (line) => post({ type: "stage", stage: "log", detail: line }),
				},
				(device, error) => fail(storageFailure(c.name, device, error), true),
			);
			host.check(vm, c);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			const message = e instanceof BootError && e.stage === "memory" ? memoryShortage(c.name, c.memoryMiB) : reason;
			link.fail(message);
			open.resolve();
			fail(message, true);
			return;
		}
		const kept = vm.kernel.block.disks.filter((disk) => disk instanceof CowDisk);
		copyDisks = host.watch(kept);
		saved = vm.exited.then((exit) => {
			over = true;
			stopSharing?.();
			link?.link(null);
			const next = nextOf(exit);
			if (next) post({ type: "halted", next });
			else if (exit.kind !== "stopped") post({ type: "exited", code: exit.code, reason: exit.reason });
			void copying?.giveUp(new Error("It stopped."));
			return saveDisks(kept);
		});
		open.resolve();
		if (releasing) {
			link.fail("The machine stopped while booting.");
			return;
		}

		post({ type: "booted", ms: Math.round(performance.now() - t0) });

		const shell = createShellTracker();
		let prompted = () => {};
		shell.expectToken(c.promptToken);
		const firstPrompt = new Promise<void>((resolve) => {
			prompted = resolve;
		});
		vm.onOutput((bytes) => {
			if (shell.phase === "unknown") {
				shell.scan(bytes);
				if (shell.phase !== "unknown") prompted();
			}
			const copy = bytes.slice();
			post({ type: "console", bytes: copy }, [copy.buffer]);
		});

		// The NICs, name, addresses, /etc/hosts and the marked prompt; with a
		// gateway, udhcpc also brings up 10.0.2.15 and the default route. A machine that
		// cannot be set up is not on the lab, so it has not booted.
		try {
			await nics.start(vm);
			const setup = setupScript({
				hostname: c.name,
				namedPrompt: c.name !== defaultName(c.n),
				addresses: c.addresses,
				hosts: c.hosts,
				gateway: c.gateway,
				promptToken: c.promptToken,
			});
			const r = await execAsRoot(vm, c.gateway ? `${alpinePackageSetup}\n${setup}` : setup);
			if (r.exitCode !== 0) {
				const message = `setup: ${String(r.stderr).trim() || `exit ${r.exitCode}`}`;
				link.fail(message);
				fail(message, true);
				return;
			}
		} catch (e) {
			// A guest that shuts down while it is set up ends the session it is set up through.
			const late = Promise.withResolvers<void>();
			setTimeout(late.resolve, GOING_DOWN_MS);
			await Promise.race([vm.exited, late.promise]);
			const message = `setup: ${e instanceof Error ? e.message : String(e)}`;
			link.fail(message);
			if (!over) fail(message, true);
			return;
		}

		// Ready is the first prompt that carries setup's marks: from here the page
		// can tell a busy shell from an idle one, and input reaches a shell that reads it.
		const outcome = await Promise.race([
			firstPrompt.then(() => "prompt" as const),
			vm.exited.then(() => "exited" as const),
		]);
		if (outcome !== "prompt" || releasing) {
			link.fail("The machine exited before it was ready.");
			return;
		}

		booting = false;
		link.ready(vm);
		post({ type: "ready", ms: Math.round(performance.now() - t0) });
		for (const m of queued.splice(0)) run(m);
	}

	return { handle, ready: () => (booting ? undefined : vm) };
}
