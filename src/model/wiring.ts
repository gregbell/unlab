// The cables of machines' NICs: plugging one into a port, taking it out, cutting it and reconnecting it, and the
// effects that tell the runtime when a cable goes in or out or its link comes up or goes down.

import { NICS, type NicNo } from "../net/index.ts";
import { nicLabel } from "./identity.ts";
import { andThen, put, step } from "./step.ts";
import {
	ACCEPTS,
	claimPorts,
	heldPorts,
	holderOf,
	holdsNic,
	isPlanError,
	lowestFreePorts,
	machineList,
	nicsOf,
	plugsOf,
	portsOf,
	samePort,
} from "./topology.ts";
import {
	type Cause,
	DEFAULT_SWITCH,
	type DeadCable,
	type Effect,
	type LabState,
	type Lifecycle,
	type LinkChange,
	type Machine,
	type MachineName,
	type NicPorts,
	type NicRef,
	type NicSpec,
	type Place,
	type PlanError,
	type Plug,
	type PlugPlan,
	type PlugPlanError,
	type PortRef,
	type Step,
	type SwitchName,
} from "./types.ts";

const UNPLUGGED: Plug = { kind: "none" };

export function plugInto(ports: NicPorts): readonly Plug[] {
	return ports.map((port) => (port === null ? UNPLUGGED : { kind: "port", port, link: "up" }));
}

/**
 * The cables that would change. A machine's name alone is all its NICs. NICs
 * of machines that take no cable now, are not there, or are already as asked are left out.
 * `link up` on an unplugged NIC takes the default switch's lowest free port.
 */
export function planLink(
	state: LabState,
	targets: readonly (MachineName | NicRef)[],
	up: boolean,
): readonly LinkChange[] | PlanError {
	const asked = new Map<string, NicRef>();
	for (const target of targets) {
		for (const ref of typeof target === "string" ? nicsOf(state, target) : [target]) {
			asked.set(`${ref.machine}:${ref.nic}`, ref);
		}
	}
	const plugs = [...asked.values()].flatMap(({ machine, nic }) => {
		const life = state.machines[machine]?.life;
		const plug = life && ACCEPTS[life.phase].cables ? plugsOf(life)[nic] : undefined;
		return plug ? [{ machine, nic, plug }] : [];
	});
	const ports = claimPorts(
		state,
		plugs.flatMap(({ plug }) => (up && plug.kind === "none" ? [DEFAULT_SWITCH] : [])),
	);
	if (isPlanError(ports)) return ports;
	let claimed = 0;
	return plugs.flatMap(({ machine, nic, plug }): LinkChange[] => {
		if (plug.kind === "none") {
			const port = up ? ports[claimed++] : null;
			return port ? [{ machine, nic, up, port, newPort: true }] : [];
		}
		return (plug.link === "up") === up ? [] : [{ machine, nic, up, port: plug.port, newPort: false }];
	});
}

/** Where the NIC's cable would go: the port that it is in, when that is in the place already. */
export function planPlug(
	state: LabState,
	{ machine, nic }: NicRef,
	{ switch: on, port }: Place,
): (PlugPlan & { readonly to: PortRef }) | PlugPlanError {
	const noPorts: PlugPlanError = { kind: "no-ports", switch: on, free: 0, wanted: 1 };
	if (!state.switches.includes(on)) return noPorts;
	const held = heldPorts(state, on);
	const own = held.find((other) => holdsNic(other) && other.machine.name === machine && other.nic === nic);
	const to = port ?? own?.port ?? lowestFreePorts(state, on, 1)[0];
	if (to === undefined) return noPorts;
	const by = held.find((other) => other.port === to);
	return by && by !== own
		? { kind: "port-taken", port: { switch: on, port: to }, by: holderOf(by) }
		: { machine, nic, to: { switch: on, port: to } };
}

/** The machine's plugged NICs, eth0 first, each with the port its cable is in. */
export function pluggedNics(life: Lifecycle): readonly { nic: NicNo; port: PortRef; link: "up" | "cut" }[] {
	const plugs = plugsOf(life);
	return NICS.flatMap((nic) => {
		const plug = plugs[nic];
		return plug?.kind === "port" ? [{ nic, port: plug.port, link: plug.link }] : [];
	});
}

/** What its machine is doing, when that keeps the links of its cables down. They come up at the first prompt, and stay until the guest has stopped. */
function unlinkedBy(life: Lifecycle): DeadCable["machine"] {
	switch (life.phase) {
		case "booting":
		case "off":
		case "restoring":
			return life.phase;
		case "stopping":
			return life.linked ? null : life.phase;
		default:
			return null;
	}
}

/** Takes down every link that is up on the switch. */
export function linksDown({ name, life }: Machine, cause: Cause): Effect[] {
	if (unlinkedBy(life) !== null) return [];
	return pluggedNics(life)
		.filter(({ link }) => link === "up")
		.map(({ port, nic }) => ({ type: "link/set", port, machine: name, nic, up: false, cause }));
}

/** A cable is put in the port or taken out of it, with the link it has. */
function replug(
	{ name, life }: Machine,
	{ nic, port, link }: ReturnType<typeof pluggedNics>[number],
	way: "in" | "out",
	cause: Cause,
): Effect {
	const by = unlinkedBy(life);
	const cut = link === "cut";
	return cut || by !== null
		? { type: "capture/dead-cable", port, machine: name, nic, cause, dead: { way, cut, machine: by } }
		: { type: "link/set", port, machine: name, nic, up: way === "in", cause, plug: true };
}

const onSwitch = (on: SwitchName) => (port: PortRef | null) => port?.switch === on;

function unplugged(life: Lifecycle, on: SwitchName): Lifecycle {
	const gone = onSwitch(on);
	if (life.phase === "failed") return life;
	if (life.phase === "removing") return { ...life, ports: life.ports.map((port) => (gone(port) ? null : port)) };
	return { ...life, plugs: life.plugs.map((plug) => (plug.kind === "port" && gone(plug.port) ? UNPLUGGED : plug)) };
}

/** Every NIC off the switch, and none to be plugged into it at a later boot. What the machines run goes on. */
export function unplugAll(state: LabState, on: SwitchName, cause: Cause): Step {
	const effects: Effect[] = [];
	const machines = { ...state.machines };
	for (const machine of machineList(state)) {
		const { name, life, spec } = machine;
		const held = portsOf(life).filter(onSwitch(on));
		const asked = spec.nics.some(({ net }) => net === on);
		if (held.length === 0 && !asked) continue;
		effects.push(
			...pluggedNics(life)
				.filter(({ port }) => port.switch === on)
				.map((cable) => replug(machine, cable, "out", cause)),
		);
		for (const port of held) effects.push({ type: "port/detach", port });
		const nics = spec.nics.map((nic): NicSpec => (nic.net === on ? { ...nic, net: "none" } : nic));
		machines[name] = { ...machine, life: unplugged(life, on), spec: { ...spec, nics } };
	}
	return step({ ...state, machines }, effects);
}

/** The ports go on the switch before the kernel boots, so its first frame has somewhere to go. */
export function attachEffects({ name, life }: Machine): Effect[] {
	return pluggedNics(life).map(({ port, nic }) => ({ type: "port/attach", port, machine: name, nic }));
}

export function link(state: LabState, changes: readonly LinkChange[], cause: Cause): Step {
	let result = step(state);
	for (const change of changes) result = andThen(result, (s) => linkOne(s, change, cause));
	return result;
}

/** The machine with one NIC's cable as given, now and for its later boots. Null for a NIC that takes no change. */
function rewired(machine: Machine, nic: NicNo, plug: Plug): Machine | null {
	const { life, spec } = machine;
	if ((life.phase !== "ready" && life.phase !== "off") || !life.plugs[nic]) return null;
	const net = plug.kind === "port" ? plug.port.switch : "none";
	const at = <T>(list: readonly T[], change: (old: T) => T) => list.map((old, i) => (i === nic ? change(old) : old));
	return {
		...machine,
		life: { ...life, plugs: at(life.plugs, () => plug) },
		spec: { ...spec, nics: at(spec.nics, (old) => ({ ...old, net })) },
	};
}

function linkOne(state: LabState, change: LinkChange, cause: Cause): Step {
	const machine = state.machines[change.machine];
	if (machine?.life.phase !== "ready" && machine?.life.phase !== "off") return step(state);
	const { port, nic, up } = change;
	const plug = machine.life.plugs[nic];
	if (!plug) return step(state);
	const fits = change.newPort
		? up && plug.kind === "none" && lowestFreePorts(state, port.switch, 1)[0] === port.port
		: plug.kind === "port" && samePort(plug.port, port) && (plug.link === "up") !== up;
	if (!fits) return step(state);

	// A cable that is cut or reconnected is the one that was there, with its conditions. One that is plugged in is new.
	const cable = plug.kind === "port" ? plug : { kind: "port" as const, port };
	const changed = rewired(machine, nic, { ...cable, link: up ? "up" : "cut" });
	if (!changed) return step(state);
	const next = put(state, changed);
	const label = nicLabel(machine, nic);
	const effects: Effect[] = [];
	if (change.newPort) effects.push({ type: "port/attach", port, machine: machine.name, nic });
	// Its link is down, and what is plugged in now says whether it comes up at the next boot.
	if (machine.life.phase === "off") {
		return step(next, [...effects, { type: "announce", text: `${label} cable ${up ? "plugged in" : "cut"}` }]);
	}
	effects.push(
		{ type: "link/set", port, machine: machine.name, nic, up, cause },
		{ type: "announce", text: `${label} link ${up ? "up" : "down"}` },
	);
	return step(next, effects);
}

/**
 * Puts one NIC's cable where the plan says, or takes it out. What runs goes on.
 * A cable that moves is as it was, cut or not and with its conditions, and a new one is whole. Ignored
 * unless that is still the plan, or when the cable is there already.
 */
export function plug(state: LabState, plan: PlugPlan, cause: Cause): Step {
	const { machine: name, nic, to } = plan;
	const machine = state.machines[name];
	const old = machine && plugsOf(machine.life)[nic];
	if (!machine || !old || (to !== null && isPlanError(planPlug(state, plan, to)))) return step(state);
	const from = old.kind === "port" ? old.port : null;
	if (to === null ? from === null : from !== null && samePort(from, to)) return step(state);
	const set: Plug =
		to === null ? UNPLUGGED : old.kind === "port" ? { ...old, port: to } : { kind: "port", port: to, link: "up" };
	const changed = rewired(machine, nic, set);
	if (!changed) return step(state);

	const effects: Effect[] = [];
	// The link first, so the switch forgets what it had learned there and the capture says so.
	if (old.kind === "port") {
		effects.push(replug(machine, { ...old, nic }, "out", cause), { type: "port/detach", port: old.port });
	}
	if (set.kind === "port") {
		const { port } = set;
		effects.push({ type: "port/attach", port, machine: name, nic }, replug(machine, { ...set, nic }, "in", cause));
	}
	const label = nicLabel(machine, nic);
	const said = to === null ? "unplugged" : `plugged into ${to.switch} port ${to.port}`;
	return step(put(state, changed), [...effects, { type: "announce", text: `${label} ${said}` }]);
}
