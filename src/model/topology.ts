// What the lab's machines and switches hold now: the phase each machine is in and what that lets it take, the
// ports its NICs are in, the ports each switch has taken, and the names and addresses that are in use. Everything
// here reads the lab and changes nothing.

import { ip4str, type NameBook, NICS, type NicNo, type NodeNic } from "../net/index.ts";
import { keysOf } from "./record.ts";
import {
	type Address,
	type Conditions,
	type HostEntry,
	type LabState,
	type Lifecycle,
	type Machine,
	type MachineName,
	type MachineSpec,
	type NicPorts,
	type NicRef,
	type NicSpec,
	NO_CONDITIONS,
	type Phase,
	type PlanError,
	type Plug,
	type PlugPlanError,
	PORTS,
	type PortNo,
	type PortRef,
	type Saving,
	type SwitchCable,
	type SwitchName,
} from "./types.ts";

/** What a machine in each phase takes. `commands` is everything that needs its guest. */
export interface Accepts {
	readonly commands: boolean;
	readonly boot: boolean;
	readonly cables: boolean;
	readonly remove: boolean;
	readonly restore: boolean;
}

export const ACCEPTS: Readonly<Record<Phase, Accepts>> = {
	booting: { commands: false, boot: false, cables: false, remove: true, restore: false },
	ready: { commands: true, boot: false, cables: true, remove: true, restore: true },
	stopping: { commands: false, boot: false, cables: false, remove: true, restore: false },
	off: { commands: false, boot: true, cables: true, remove: true, restore: true },
	restoring: { commands: false, boot: false, cables: false, remove: true, restore: false },
	failed: { commands: false, boot: true, cables: false, remove: true, restore: true },
	removing: { commands: false, boot: false, cables: false, remove: false, restore: false },
};

/** The machines in rail order, which is spawn order. */
export function machineList(state: Pick<LabState, "machines" | "rail">): readonly Machine[] {
	return state.rail.flatMap((name) => state.machines[name] ?? []);
}

/** One for each NIC, eth0 first. None while it is failed or being removed. */
export function plugsOf(life: Lifecycle): readonly Plug[] {
	return life.phase === "failed" || life.phase === "removing" ? [] : life.plugs;
}

/** The port each NIC holds. Cut cables, and machines that are off or being removed, still hold theirs. A failed machine has none. */
export function nicPortsOf(life: Lifecycle): NicPorts {
	if (life.phase === "removing") return life.ports;
	return plugsOf(life).map((plug) => (plug.kind === "port" ? plug.port : null));
}

export function portsOf(life: Lifecycle): readonly PortRef[] {
	return nicPortsOf(life).flatMap((port) => port ?? []);
}

/** The checkpoint that is being saved. Its disks are not to stop or start under it. */
export function savingOf(life: Lifecycle): Saving | null {
	return life.phase === "ready" || life.phase === "off" ? (life.saving ?? null) : null;
}

export function samePort(a: PortRef, b: PortRef): boolean {
	return a.switch === b.switch && a.port === b.port;
}

export function takenPorts(state: LabState, on: SwitchName): ReadonlySet<PortNo> {
	return new Set(heldPorts(state, on).map(({ port }) => port));
}

/** What goes by the name now. A machine that is being removed still does. */
export function nameHolder(state: LabState, name: MachineName | SwitchName): "machine" | "switch" | null {
	if (state.switches.some((other) => other === name)) return "switch";
	return state.rail.some((other) => other === name) ? "machine" : null;
}

/** A port and the NIC whose cable is in it, or was when its machine began to go. */
export interface NicPort {
	readonly port: PortNo;
	readonly machine: Machine;
	readonly nic: NicNo;
	/** The cable's. */
	readonly conditions: Conditions;
}

/** A port and where the cable in it goes: another port of a switch. */
export interface CablePort {
	readonly port: PortNo;
	readonly far: PortRef;
	readonly link: SwitchCable["link"];
	readonly conditions: Conditions;
}

export type HeldPort = NicPort | CablePort;

export function holdsNic(held: HeldPort): held is NicPort {
	return "machine" in held;
}

/** What says which ports are taken. */
export type Wiring = Pick<LabState, "machines" | "rail" | "switchCables">;

/** The ports of the switch that are taken, lowest first. */
export function heldPorts(state: Wiring, on: SwitchName): readonly HeldPort[] {
	const nics = machineList(state).flatMap((machine) => {
		const ports = nicPortsOf(machine.life);
		const plugs = plugsOf(machine.life);
		return NICS.flatMap((nic): NicPort[] => {
			const ref = ports[nic];
			const plug = plugs[nic];
			const conditions = (plug?.kind === "port" && plug.conditions) || NO_CONDITIONS;
			return ref?.switch === on ? [{ port: ref.port, machine, nic, conditions }] : [];
		});
	});
	const cables = state.switchCables.flatMap(({ ends: [a, b], link, conditions = NO_CONDITIONS }): CablePort[] => [
		...(a.switch === on ? [{ port: a.port, far: b, link, conditions }] : []),
		...(b.switch === on ? [{ port: b.port, far: a, link, conditions }] : []),
	]);
	return [...nics, ...cables].sort((a, b) => a.port - b.port);
}

/** Those of them that NICs are in. */
export function nicPorts(state: Wiring, on: SwitchName): readonly NicPort[] {
	return heldPorts(state, on).filter(holdsNic);
}

/** Whose cable is in the port: a NIC's, or that from another port of a switch. */
export function holderOf(held: HeldPort): NicRef | PortRef {
	return holdsNic(held) ? { machine: held.machine.name, nic: held.nic } : held.far;
}

/** Up to `count` of the switch's free ports, lowest first. A switch that is not there has none. */
export function lowestFreePorts(state: LabState, on: SwitchName, count: number): readonly PortNo[] {
	if (!state.switches.includes(on)) return [];
	const taken = takenPorts(state, on);
	return PORTS.filter((port) => !taken.has(port)).slice(0, Math.max(0, count));
}

/** The address a machine goes by: the first one the lab set on it, or null when it set none. */
export function addressOf({ spec }: Pick<Machine, "spec">): Address | null {
	return addressed(spec)[0]?.address ?? null;
}

/** Every machine in the lab that has an address, for each guest's /etc/hosts. */
export function hostsFor(state: LabState): readonly HostEntry[] {
	return machineList(state).flatMap((machine) => {
		const address = addressOf(machine);
		return address ? [{ ip: ip4str(address.ip), name: machine.name }] : [];
	});
}

/** A machine's NICs that have an address, eth0 first. */
export function addressed(spec: MachineSpec): readonly { readonly nic: NicNo; readonly address: Address }[] {
	return NICS.flatMap((nic) => {
		const address = spec.nics[nic]?.address;
		return address ? [{ nic, address }] : [];
	});
}

type Named = Pick<LabState, "machines" | "rail" | "departed" | "switches" | "departedSwitches">;

/** Who is who in the lab now. What is gone keeps its name until something else takes it. */
export function nameBook(state: Named): NameBook {
	const holders = new Map<MachineName, number>();
	for (const name of keysOf(state.departed)) {
		const gone = state.departed[name];
		if (gone) holders.set(name, gone.n);
	}
	const addresses = new Map<number, NodeNic>();
	for (const { n, name, spec } of machineList(state)) {
		holders.set(name, n);
		for (const { nic, address } of addressed(spec)) addresses.set(address.ip, { n, nic });
	}
	return {
		addresses,
		names: new Map([...holders].map(([name, n]) => [n, name])),
		switches: new Set([...state.switches, ...state.departedSwitches]),
	};
}

export function isPlanError(plan: object | null): plan is PlanError | PlugPlanError {
	return plan !== null && "kind" in plan;
}

/** Each NIC's lowest free port on its switch, in order. Null for one on none. */
export function claimPorts(state: LabState, nets: readonly NicSpec["net"][]): NicPorts | PlanError {
	const ports: (PortRef | null)[] = nets.map(() => null);
	for (const on of new Set(nets)) {
		if (on === "none") continue;
		const nics = nets.flatMap((net, nic) => (net === on ? [nic] : []));
		const free = lowestFreePorts(state, on, nics.length);
		if (free.length < nics.length) return { kind: "no-ports", switch: on, free: free.length, wanted: nics.length };
		for (const [i, nic] of nics.entries()) {
			const port = free[i];
			if (port !== undefined) ports[nic] = { switch: on, port };
		}
	}
	return ports;
}

/** Whether the machine's name alone does not say which NIC. False for a machine that is gone. */
export function severalNics(state: Pick<LabState, "machines">, name: MachineName): boolean {
	return (state.machines[name]?.spec.nics.length ?? 1) > 1;
}

/** Every NIC the machine was spawned with, eth0 first. */
export function nicsOf(state: Pick<LabState, "machines">, name: MachineName): readonly NicRef[] {
	const count = state.machines[name]?.spec.nics.length ?? 0;
	return NICS.slice(0, count).map((nic) => ({ machine: name, nic }));
}

/** The machine, if this event is about its current boot attempt. */
export function onAttempt(state: LabState, name: MachineName, attempt: number): Machine | null {
	const machine = state.machines[name];
	return machine && machine.life.attempt === attempt ? machine : null;
}
