// The lab's switches and cables, by the model's names, on the fabric. It knows
// which slot of the fabric each switch is in and whose cable is in each port,
// performs the effects that plug, cut and set up switches and cables, and
// carries machines' frames into the fabric. Nothing else touches the fabric.

import type { CaptureLog } from "../capture/index.ts";
import type {
	CableCounters,
	Effect,
	MachineName,
	NicNo,
	NicRef,
	PortNo,
	PortRef,
	RuntimeEvent,
	SwitchName,
} from "../model/index.ts";
import { switchAddress } from "../net/index.ts";
import type { Clock } from "./clock.ts";
import type { Fabric, FabricEvents, MacEntry, PortCounters, SwitchCounters } from "./fabric.ts";
import { createPump } from "./pump.ts";

/** Switch facts the model does not hold. Read them on a tick while they are on screen. */
export interface RuntimeReads {
	macTable(of: SwitchName): readonly MacEntry[];
	counters(port: PortRef): PortCounters | undefined;
	/** What the cable in the port has carried and dropped, both ways. */
	carried(port: PortRef): CableCounters | undefined;
	/** The whole switch's. */
	totals(of: SwitchName): SwitchCounters;
}

/** The effects that are the switchboard's to perform. */
export type SwitchEffect = Extract<
	Effect,
	{
		readonly type:
			| "port/attach"
			| "port/detach"
			| "cable/attach"
			| "cable/detach"
			| "cable/link"
			| "link/set"
			| "switch/remove"
			| "port/vlan"
			| "port/conditions"
			| "switch/stp"
			| "switch/priority"
			| "port/cost";
	}
>;

export interface SwitchboardDeps {
	readonly clock: Clock;
	readonly newFabric: (events: FabricEvents) => Fabric;
	readonly capture: CaptureLog;
	readonly dispatch: (event: RuntimeEvent) => void;
	/** Hand a frame to the machine's NIC, unless the machine has been dropped. */
	readonly deliver: (machine: MachineName, nic: NicNo, frame: Uint8Array) => void;
}

export interface Switchboard {
	perform(effect: SwitchEffect): void;
	/** A frame that the machine's NIC put on its cable. */
	receive(machine: MachineName, nic: NicNo, frame: Uint8Array): void;
	/** Carries frames from now while the fabric has something to do: a spanning tree works out a change when drained. */
	wake(): void;
	/** While a switch storms, the model has its numbers once a tick. */
	readStorms(): void;
	readonly reads: RuntimeReads;
	/** Every switch goes, and the pump stops. Reports nothing. */
	dispose(): void;
}

/** One port of a switch that there is. */
interface Socket {
	readonly slot: number;
	readonly port: PortNo;
}

interface SwitchEntry {
	/** Where it is in the fabric. */
	readonly slot: number;
	/** Whose cable is in each port that a NIC's is in. */
	readonly cables: Map<PortNo, NicRef>;
}

const NOTHING_CARRIED: SwitchCounters = { in: 0, delivered: 0, flooded: 0, dropped: 0 };

export function createSwitchboard(deps: SwitchboardDeps): Switchboard {
	const { capture, dispatch } = deps;
	const now = () => deps.clock.now();
	const switches = new Map<SwitchName, SwitchEntry>();
	/** Where each plugged NIC's frames go in. The same cables as the switches', found by NIC. */
	const plugged = new Map<MachineName, Map<NicNo, Socket>>();
	/** The name of the switch in each slot of the fabric. */
	const slots: (SwitchName | undefined)[] = [];
	const fabric = deps.newFabric({
		tap(slot, e) {
			const name = slots[slot];
			if (name) capture.appendFrame({ switch: name, ...e });
		},
		storm(slot, { since, rate, looped, dropped }, over) {
			const name = slots[slot];
			if (!name) return;
			capture.appendStorm({ switch: name, over, looped, dropped, ms: now() - since });
			dispatch({ type: "switch/storm", switch: name, storm: over ? null : { since, rate, dropped } });
		},
		tree(slot, tree) {
			const name = slots[slot];
			if (name) dispatch({ type: "switch/tree", switch: name, tree });
		},
	});
	const pump = createPump(fabric, deps.clock);

	/** Made the first time a port of it is named. */
	const switchOf = (name: SwitchName): SwitchEntry => {
		const known = switches.get(name);
		if (known) return known;
		const entry: SwitchEntry = { slot: fabric.addSwitch(), cables: new Map() };
		slots[entry.slot] = name;
		switches.set(name, entry);
		return entry;
	};

	/** Whatever is in the port comes out. A cable to another switch comes out of that one too. */
	const unplug = ({ switch: on, port }: PortRef): void => {
		const entry = switches.get(on);
		if (!entry) return;
		fabric.detach(entry.slot, port);
		const held = entry.cables.get(port);
		if (!held) return;
		entry.cables.delete(port);
		const nics = plugged.get(held.machine);
		const at = nics?.get(held.nic);
		if (at?.slot === entry.slot && at.port === port) nics?.delete(held.nic);
	};

	const dropSwitch = (name: SwitchName): void => {
		const entry = switches.get(name);
		if (!entry) return;
		for (const port of entry.cables.keys()) unplug({ switch: name, port });
		fabric.removeSwitch(entry.slot, now());
		slots[entry.slot] = undefined;
		switches.delete(name);
	};

	/** Whether the cable that goes from the first port to the second is in. */
	const cabled = ([a, b]: readonly [PortRef, PortRef]): boolean => {
		const from = switches.get(a.switch);
		const far = from && fabric.farEnd(from.slot, a.port);
		return far !== null && far !== undefined && far.slot === switches.get(b.switch)?.slot && far.port === b.port;
	};

	function perform(effect: SwitchEffect): void {
		switch (effect.type) {
			case "port/attach": {
				const { machine, nic } = effect;
				const { port } = effect.port;
				const { slot, cables } = switchOf(effect.port.switch);
				const held = cables.get(port);
				if (held?.machine === machine && held.nic === nic) return;
				unplug(effect.port);
				cables.set(port, { machine, nic });
				const nics = plugged.get(machine) ?? new Map<NicNo, Socket>();
				plugged.set(machine, nics.set(nic, { slot, port }));
				fabric.attach(slot, port, { deliver: (frame) => deps.deliver(machine, nic, frame) });
				// Reserved, not live: the model raises the link when the machine is ready.
				fabric.setLink(slot, port, false);
				return;
			}
			case "cable/attach": {
				if (cabled(effect.ends)) return;
				const [a, b] = effect.ends;
				unplug(a);
				unplug(b);
				const from = { slot: switchOf(a.switch).slot, port: a.port };
				fabric.cable(from, { slot: switchOf(b.switch).slot, port: b.port });
				// As a NIC's: the link is the model's to raise.
				fabric.setLink(from.slot, from.port, false);
				return;
			}
			case "cable/detach":
				if (cabled(effect.ends)) unplug(effect.ends[0]);
				return;
			case "cable/link": {
				const { ends, up, cause, plug, cut } = effect;
				if (cabled(ends) && !cut) fabric.setLink(switchOf(ends[0].switch).slot, ends[0].port, up);
				capture.appendCable({ ends, up, cause, plug, cut });
				return;
			}
			case "port/detach":
				unplug(effect.port);
				return;
			case "switch/remove":
				// One that comes back under its name is another switch.
				dropSwitch(effect.switch);
				return;
			case "link/set": {
				const { port, machine, nic, up, cause, plug } = effect;
				fabric.setLink(switchOf(port.switch).slot, port.port, up);
				capture.appendLink({ port, machine, nic, up, cause, plug });
				return;
			}
			case "port/vlan":
				fabric.setVlan(switchOf(effect.port.switch).slot, effect.port.port, effect.vlan);
				return;
			case "port/conditions":
				fabric.setConditions(switchOf(effect.port.switch).slot, effect.port.port, effect.conditions);
				return;
			case "switch/stp": {
				const bridge = effect.on ? { address: switchAddress(effect.switch) } : null;
				fabric.setTree(switchOf(effect.switch).slot, bridge);
				return;
			}
			case "switch/priority":
				fabric.setPriority(switchOf(effect.switch).slot, effect.priority);
				return;
			case "port/cost":
				fabric.setCost(switchOf(effect.port.switch).slot, effect.port.port, effect.cost);
				return;
			default:
				effect satisfies never;
		}
	}

	return {
		perform,
		receive(machine, nic, frame) {
			const at = plugged.get(machine)?.get(nic);
			if (at) pump.receive(at.slot, at.port, frame);
		},
		wake() {
			if (fabric.busy) pump.wake();
		},
		readStorms() {
			for (const [name, { slot }] of switches) {
				const reading = fabric.storm(slot, now());
				if (!reading) continue;
				const { since, rate, dropped } = reading;
				dispatch({ type: "switch/storm", switch: name, storm: { since, rate, dropped } });
			}
		},
		reads: {
			macTable(of) {
				const entry = switches.get(of);
				return entry ? fabric.macTable(entry.slot, now()) : [];
			},
			counters({ switch: of, port }) {
				const entry = switches.get(of);
				return entry && fabric.counters(entry.slot, port);
			},
			carried({ switch: of, port }) {
				const entry = switches.get(of);
				return entry && fabric.carried(entry.slot, port);
			},
			totals(of) {
				const entry = switches.get(of);
				return entry ? fabric.totals(entry.slot) : NOTHING_CARRIED;
			},
		},
		dispose() {
			pump.stop();
			for (const name of switches.keys()) dropSwitch(name);
		},
	};
}
