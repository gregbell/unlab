// Machines on switches, each in its own thread, for tests on real kernels in Node.

import { randomBytes } from "node:crypto";
import {
	type BootConfig,
	type BridgePriority,
	type CableCounters,
	type ConditionValues,
	DEFAULT_SWITCH,
	type HostEntry,
	type MachineName,
	nicMac,
	type PathCost,
	type PortNo,
	type PortVlan,
	type Tree,
} from "../../src/model/index.ts";
import {
	addressStr,
	defaultAddress,
	defaultName,
	ip4str,
	macStr,
	NICS,
	type NicNo,
	nodeMac,
} from "../../src/net/index.ts";
import { nodeClock } from "../../src/runtime/clock.ts";
import { Fabric, type MacEntry, type TapEvent } from "../../src/runtime/fabric.ts";
import type { LinkTarget } from "../../src/runtime/machine-link.ts";
import { createPump } from "../../src/runtime/pump.ts";
import type { StormReading } from "../../src/runtime/storm.ts";
import { DEFAULT_TTY_SIZE, type Vm } from "../../src/runtime/vm.ts";
import { conditions, seededStreams } from "../support/conditions.ts";
import { address, gib, named } from "../support/model.ts";
import { imageBytes, type NodeVms, nodeVms } from "./node-vms.ts";
import type { ExecDone } from "./vm-worker.ts";

export interface MachineSetup {
	readonly n: number;
	/** A name someone chose. Left out, node<n>. */
	readonly name?: string;
	/** The port each NIC is plugged into, eth0 first. Null leaves it unplugged. */
	readonly ports: readonly (PortNo | null)[];
	/** The switch that those ports are of, by its number. Left out, the first. */
	readonly on?: number;
	/** Each NIC's address, or null for none. Left out, the lab's own choice. */
	readonly addr?: readonly (string | null)[];
	readonly distro?: "alpine" | "debian" | "lab";
	/** `packages` is the app's own gateway, which reaches only the package repositories. */
	readonly gateway?: boolean | "packages";
	/** Left out, 256. */
	readonly memoryMiB?: number;
	/** Left out, one. */
	readonly cpus?: number;
	/** The size of an empty disk, /dev/wdb, in GiB. Left out, none. */
	readonly diskGiB?: number;
}

export interface TestMachine {
	readonly name: string;
	/** How long it took to be set up, kernel included. */
	readonly bootMs: number;
	readonly exerciseShell: Vm["exerciseShell"];
	readonly macs: readonly string[];
	/** Run a shell script as root. */
	exec(cmd: string): Promise<ExecDone>;
	/** Run one that must succeed, and return what it printed. */
	run(cmd: string): Promise<string>;
	/** Type into the console. */
	type(data: string): void;
	/** What the console has printed, without escape sequences. */
	console(): string;
	/** What the machine said when a NIC went away. */
	readonly lost: readonly string[];
	/** Link it with a CLI as the page would, or unlink it. */
	link(target: LinkTarget | null): void;
	/** Put a frame on one of its NICs, as the switch would. */
	deliver(nic: NicNo, frame: Uint8Array): void;
}

/** One switch of the lab's, by its ports. */
export interface TestSwitch {
	setLink(port: PortNo, up: boolean): void;
	/** What the port carries from now on. */
	setVlan(port: PortNo, vlan: PortVlan): void;
	/** How the cable in the port treats frames from now on. One between switches is told at both its ports, as the lab does. */
	setConditions(port: PortNo, values: ConditionValues): void;
	/** What the cable in the port has carried and dropped. */
	carried(port: PortNo): CableCounters;
	macTable(): readonly MacEntry[];
	/** What it has dropped at its cables to other switches, which were full. */
	readonly dropped: number;
	/** Its storm now, or null. */
	storm(): StormReading | null;
	/** Has it take part in the spanning tree, or take none. Of the switches of a lab, the first has the lowest address. */
	setTree(on: boolean): void;
	/** Its part in the spanning tree now, or null. */
	tree(): Tree | null;
	/** Its priority in the spanning tree from now on, whether or not it takes part. */
	setPriority(priority: BridgePriority): void;
	/** What the port adds to the way to the root through it from now on. */
	setCost(port: PortNo, cost: PathCost): void;
}

/** A frame as one of the switches carried it. */
export interface SwitchedTap extends TapEvent {
	/** The number of the switch. */
	readonly switch: number;
	/** ms since the lab was made. */
	readonly at: number;
}

export interface TestLab {
	/** The first switch. */
	readonly sw: TestSwitch;
	readonly switches: readonly TestSwitch[];
	/** Every frame that a switch accepted, in order. */
	readonly frames: SwitchedTap[];
	/** Each storm that began or ended, in order. */
	readonly storms: { readonly switch: number; readonly over: boolean; readonly at: number }[];
	/** Each change of a switch's part in the spanning tree, in order. */
	readonly trees: { readonly switch: number; readonly tree: Tree; readonly at: number }[];
	readonly machines: readonly TestMachine[];
	/** ms since the lab was made, on the clock that its frames are stamped with. */
	now(): number;
	stop(): Promise<void>;
}

/** A cable between two switches: the number and the port of each. One that is cut is there, and carries nothing. */
export type TestCable = readonly [number, PortNo, number, PortNo, "cut"?];

export interface Wiring {
	/** How many switches. Left out, one. */
	readonly switches?: number;
	readonly cables?: readonly TestCable[];
}

export async function bootLab(setups: readonly MachineSetup[], wiring: Wiring = {}): Promise<TestLab> {
	const clock = nodeClock();
	const frames: SwitchedTap[] = [];
	const storms: TestLab["storms"] = [];
	const trees: TestLab["trees"] = [];
	// What a cable loses and reorders is the same from run to run.
	const fabric = new Fabric(
		{
			tap: (slot, e) => frames.push({ ...e, switch: slot, at: clock.now() }),
			storm: (slot, _reading, over) => storms.push({ switch: slot, over, at: clock.now() }),
			tree: (slot, tree) => trees.push({ switch: slot, tree, at: clock.now() }),
		},
		{ random: seededStreams() },
	);
	const pump = createPump(fabric, clock);
	const switches = Array.from({ length: wiring.switches ?? 1 }, (): TestSwitch => {
		const slot = fabric.addSwitch();
		return {
			// As the lab does after it has told the switches something: a spanning tree works it out when it is drained.
			setLink(port, up) {
				fabric.setLink(slot, port, up);
				pump.wake();
			},
			setTree(on) {
				fabric.setTree(slot, on ? { address: 0x0200_0000_0001 + slot } : null);
				pump.wake();
			},
			tree: () => fabric.tree(slot),
			setPriority(priority) {
				fabric.setPriority(slot, priority);
				pump.wake();
			},
			setCost(port, cost) {
				fabric.setCost(slot, port, cost);
				pump.wake();
			},
			setVlan: (port, vlan) => fabric.setVlan(slot, port, vlan),
			setConditions(port, values) {
				const far = fabric.farEnd(slot, port);
				fabric.setConditions(slot, port, conditions(values));
				if (far) fabric.setConditions(far.slot, far.port, conditions(values));
			},
			carried: (port) => fabric.carried(slot, port) ?? { delivered: 0, dropped: { loss: 0, rate: 0, mtu: 0 } },
			macTable: () => fabric.macTable(slot, clock.now()),
			get dropped() {
				return fabric.totals(slot).dropped;
			},
			storm: () => fabric.storm(slot, clock.now()),
		};
	});
	for (const [a, portA, b, portB, cut] of wiring.cables ?? []) {
		fabric.cable({ slot: a, port: portA }, { slot: b, port: portB });
		if (cut) fabric.setLink(a, portA, false);
	}
	const vms = nodeVms((machine) => setups.some((setup) => nameOf(setup) === machine && setup.gateway === true));
	const stop = async () => {
		pump.stop();
		clock.stop();
		await vms.stop();
	};
	const hosts = setups.flatMap((setup) => {
		const first = addressesOf(setup).find((a) => a !== null);
		return first ? [{ ip: ip4str(first.ip), name: nameOf(setup) }] : [];
	});

	const boot = (setup: MachineSetup): Promise<TestMachine> => {
		const slot = setup.on ?? 0;
		const machine = startMachine(vms, bootOf(setup, hosts), (nic, frame) => {
			const port = setup.ports[nic];
			if (port) pump.receive(slot, port, frame);
		});
		for (const nic of NICS) {
			const port = setup.ports[nic];
			if (port) fabric.attach(slot, port, { deliver: (frame) => machine.deliver(nic, frame) });
		}
		return machine.ready;
	};

	try {
		const machines = await Promise.all(setups.map(boot));
		return { sw: switches[0], switches, frames, storms, trees, machines, now: () => clock.now(), stop };
	} catch (error) {
		await stop();
		throw error;
	}
}

const addressesOf = ({ n, ports, addr }: MachineSetup) =>
	(addr ?? ports.map((_, nic) => (nic === 0 ? addressStr(defaultAddress(n)) : null))).map((text) =>
		text === null ? null : address(text),
	);

const nameOf = ({ n, name }: MachineSetup): MachineName => (name === undefined ? defaultName(n) : named(name));

/** What the model would boot the machine with. */
function bootOf(setup: MachineSetup, hosts: readonly HostEntry[]): BootConfig {
	const n = setup.n;
	return {
		identity: { n, name: nameOf(setup), mac: macStr(nodeMac(n)) },
		spec: {
			image: setup.distro ?? "alpine",
			memMiB: setup.memoryMiB ?? 256,
			cpus: setup.cpus,
			disks: { root: "4", extra: setup.diskGiB ? [gib(setup.diskGiB)] : [] },
			gateway: setup.gateway !== undefined && setup.gateway !== false,
			nics: addressesOf(setup).map((address) => ({ net: DEFAULT_SWITCH, address })),
		},
		set: 0,
		hosts,
	};
}

/** A machine started as the page starts one, which no switch has yet: what it sends goes to `frames`. */
function startMachine(
	vms: NodeVms,
	config: BootConfig,
	frames: (nic: NicNo, frame: Uint8Array) => void,
): { readonly deliver: TestMachine["deliver"]; readonly ready: Promise<TestMachine> } {
	const { name } = config.identity;
	const lost: string[] = [];
	const decoder = new TextDecoder();
	let printed = "";
	const booted = Promise.withResolvers<number>();
	const vm = vms.startVm(
		{
			machine: name,
			attempt: 1,
			config,
			...DEFAULT_TTY_SIZE,
			image: imageBytes(config.spec.image),
			released: Promise.resolve(),
			promptToken: randomBytes(8).toString("hex"),
		},
		{
			stage() {},
			ready: (_, bootMs) => booted.resolve(bootMs),
			failed: (_, reason) => booted.reject(new Error(`${name}: ${reason}`)),
			halted() {},
			nicLost: (_, __, reason) => lost.push(reason),
			copied() {},
			wrote() {},
			frame: (_, nic, frame) => frames(nic, frame),
			consoleBytes(_, bytes) {
				printed += decoder.decode(bytes, { stream: true });
			},
			ptyOpened() {},
			ptyBytes() {},
			ptyExited() {},
		},
	);
	const deliver = (nic: NicNo, frame: Uint8Array) => vm.deliver(nic, frame);
	const ready = booted.promise.then((bootMs): TestMachine => {
		const exec = (cmd: string) => vms.exec(name, cmd);
		return {
			name,
			bootMs,
			macs: config.spec.nics.map((_, nic) => nicMac(config.identity.n, nic as NicNo)),
			exec,
			async run(cmd) {
				const done = await exec(cmd);
				if (done.exitCode !== 0) {
					throw new Error(`${name}: ${cmd}: exit ${done.exitCode}\n${done.stdout}${done.stderr}`);
				}
				return done.stdout;
			},
			exerciseShell: vm.exerciseShell,
			type: (data) => vm.write("console", data),
			// biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences start with one.
			console: () => printed.replace(/\x1b(?:\][^\x07]*\x07|\[[\d;?]*[a-zA-Z])/g, ""),
			lost,
			link: (target) => vm.link(target),
			deliver,
		};
	});
	return { deliver, ready };
}
