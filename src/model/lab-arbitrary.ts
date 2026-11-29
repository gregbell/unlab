// Labs of every shape for the model's property tests, built through `update` from what a person or the runtime could do.

import fc from "fast-check";
import {
	checkpoint,
	hasFailed,
	hasHalted,
	hasStopped,
	isReady,
	isRestored,
	isSaved,
	power,
	remove,
	spawnRequest,
	switchNamed,
} from "../../test/support/model.ts";
import { isCablePlanError, planCable } from "./cables.ts";
import { planRestore } from "./checkpoints.ts";
import { planBoot, planSpawn } from "./machines.ts";
import { planSwitch } from "./switches.ts";
import { heldPorts, isPlanError } from "./topology.ts";
import {
	type BridgePriority,
	type Conditions,
	type LabEvent,
	type LabState,
	type MachineName,
	type NicNo,
	type PathCost,
	PORTS,
	type PortVlan,
	type VlanId,
} from "./types.ts";
import { planLink, planPlug } from "./wiring.ts";

const KINDS = [
	"spawn",
	"spawn",
	"ready",
	"ready",
	"ready",
	"ready",
	"ready",
	"ready",
	"failed",
	"stopped",
	"halted",
	"power",
	"boot",
	"remove",
	"addSwitch",
	"removeSwitch",
	"plug",
	"plug",
	"plug",
	"link",
	"link",
	"cable",
	"cable",
	"uncable",
	"cableLink",
	"vlan",
	"vlan",
	"cost",
	"priority",
	"stp",
	"stp",
	"conditions",
	"conditions",
	"checkpoint",
	"checkpoint",
	"saved",
	"saved",
	"restore",
	"restored",
	"forget",
	"shell",
	"focus",
	"tick",
] as const;

/** One thing that happens to a lab, as numbers that `labEvent` reads against the lab as it stands. */
export interface LabIntent {
	readonly kind: (typeof KINDS)[number];
	readonly a: number;
	readonly b: number;
	readonly c: number;
}

/** Runs of what can happen in a lab, from spawning to VLANs, conditions and checkpoints. */
export const labIntents: fc.Arbitrary<readonly LabIntent[]> = fc.array(
	fc.record({ kind: fc.constantFrom(...KINDS), a: fc.nat(40), b: fc.nat(40), c: fc.nat(40) }),
	{ minLength: 20, maxLength: 80 },
);

const ADDRESSES = ["10.1.0.1/24", "10.1.0.2/24", "10.2.0.1/24", "10.0.2.5/24", "10.1.0.9/16", null] as const;
const VLANS: readonly PortVlan[] = [
	{ mode: "access", vlan: 10 as VlanId },
	{ mode: "access", vlan: 1 as VlanId },
	{ mode: "trunk", allowed: "all", native: 1 as VlanId },
	{ mode: "trunk", allowed: [10, 20] as VlanId[], native: 10 as VlanId },
];
const COSTS = [20_000, 100, 5] as PathCost[];
const PRIORITIES = [32_768, 4096, 0] as BridgePriority[];
const CONDITIONS = [{}, { delay: 100 }, { mtu: 1400, loss: 10 }, { delay: 20, reorder: 5 }] as Conditions[];

/** The event the intent stands for in this lab, or null when it stands for none. Some are stale or repeated. */
export function labEvent({ kind, a, b, c }: LabIntent, s: LabState): LabEvent | null {
	const gone = a % 9 === 0 ? (Object.keys(s.departed) as MachineName[]) : [];
	const names = [...s.rail, ...gone];
	const name: MachineName | undefined = names[a % Math.max(1, names.length)];
	const found = name === undefined ? undefined : s.machines[name];
	const on = s.switches[b % s.switches.length];
	const held = heldPorts(s, on);
	const taken = held[c % Math.max(1, held.length)];
	const port = { switch: on, port: taken && c % 4 !== 0 ? taken.port : PORTS[c % PORTS.length] };
	const attempt = (found?.life.attempt ?? 1) - (b % 7 === 0 ? 1 : 0);
	switch (kind) {
		case "spawn": {
			const nets = Array.from({ length: 1 + (b % 3) }, (_, i) =>
				(c + i) % 4 === 3 ? ("none" as const) : s.switches[(c + i) % s.switches.length],
			);
			const addr = a % 3 === 0 ? nets.map((_, i) => ADDRESSES[(b + i * c) % ADDRESSES.length]) : undefined;
			const request = {
				...spawnRequest({ net: nets, addr, memMiB: [128, 256, 4096][c % 3], extra: c % 4 ? [] : [1] }),
				cpus: [1, 2, 16][b % 3],
			};
			const plan = planSpawn(s, 1 + (a % 2), request);
			return isPlanError(plan) ? null : { type: "cmd/spawn", plan, at: s.now };
		}
		case "ready": {
			const booting = s.rail.filter((other) => s.machines[other]?.life.phase === "booting");
			const next = booting[a % Math.max(1, booting.length)] ?? name;
			return next ? isReady(next, (s.machines[next]?.life.attempt ?? 1) - (b % 7 === 0 ? 1 : 0)) : null;
		}
		case "failed":
			return name ? hasFailed(name, attempt) : null;
		case "stopped":
			return name ? hasStopped(name, attempt, b % 3 !== 0, s.now) : null;
		case "halted":
			return name ? hasHalted(name, c % 2 ? "off" : "reboot", attempt) : null;
		case "power":
			return name ? power(c % 2 ? "off" : "reboot", name) : null;
		case "boot": {
			const machines = name ? planBoot(s, [name]) : [];
			return isPlanError(machines) || machines.length === 0 ? null : { type: "cmd/boot", machines, at: s.now };
		}
		case "remove":
			return name ? remove(name) : null;
		case "addSwitch": {
			const plan = planSwitch(s, a % 3 === 0 ? null : switchNamed(["lan", "wan"][a % 2]));
			return "kind" in plan ? null : { type: "cmd/switch-add", plan };
		}
		case "removeSwitch":
			return { type: "cmd/switch-remove", switch: on, cause: "bar" };
		case "plug": {
			if (!name) return null;
			const nic = { machine: name, nic: (b % 3) as NicNo };
			if (c % 5 === 0) return { type: "cmd/plug", plan: { ...nic, to: null }, cause: "bar" };
			const plan = planPlug(s, nic, { switch: on, port: c % 2 ? null : port.port });
			return isPlanError(plan) ? null : { type: "cmd/plug", plan, cause: "bar" };
		}
		case "link": {
			const changes = name ? planLink(s, [name], b % 2 === 0) : [];
			return isPlanError(changes) || changes.length === 0 ? null : { type: "cmd/link", changes, cause: "bar" };
		}
		case "cable": {
			const far = s.switches[a % s.switches.length];
			const plan = planCable(s, { switch: on, port: null }, { switch: far, port: null });
			return isCablePlanError(plan) ? null : { type: "cmd/cable", plan, cause: "bar" };
		}
		case "uncable":
		case "cableLink": {
			const held = s.switchCables[a % (s.switchCables.length + 1)];
			if (!held) return null;
			const end = held.ends[b % 2];
			return kind === "uncable"
				? { type: "cmd/uncable", port: end, cause: "bar" }
				: { type: "cmd/cable-link", changes: [{ port: end, up: c % 2 === 0 }], cause: "bar" };
		}
		case "vlan":
			return { type: "cmd/vlan", port, vlan: VLANS[a % VLANS.length] };
		case "cost":
			return { type: "cmd/cost", port, cost: COSTS[a % COSTS.length] };
		case "priority":
			return { type: "cmd/priority", switches: [on], priority: PRIORITIES[a % PRIORITIES.length] };
		case "stp":
			return { type: "cmd/stp", switches: [on], on: a % 3 !== 0 };
		case "conditions":
			return { type: "cmd/conditions", changes: [{ port, conditions: CONDITIONS[a % CONDITIONS.length] }] };
		case "checkpoint":
			return name ? checkpoint(name, `c${c % 3}`) : null;
		case "saved": {
			const life = found?.life;
			const set = life?.phase === "ready" || life?.phase === "off" ? life.saving?.set : undefined;
			return name && set !== undefined ? isSaved(name, set, attempt) : null;
		}
		case "restore": {
			const set = found?.sets.checkpoints[c % (found.sets.checkpoints.length + 1)]?.set;
			const plan = name && set !== undefined ? planRestore(s, name, set) : null;
			return plan === null || isPlanError(plan) ? null : { type: "cmd/restore", plan };
		}
		case "restored":
			return name && found?.life.phase === "restoring" ? isRestored(name, found.life.set, attempt, s.now) : null;
		case "forget": {
			const set = found?.sets.checkpoints[0]?.set;
			return name && set !== undefined ? { type: "cmd/forget", machine: name, set } : null;
		}
		case "shell":
			return name ? { type: "cmd/shell", machine: name } : null;
		case "focus":
			return name ? { type: "cmd/focus", target: name, mode: (["plain", "main", "max"] as const)[c % 3] } : null;
		case "tick":
			return { type: "tick", now: s.now + [0, 1000, 130_000][c % 3] };
	}
}
