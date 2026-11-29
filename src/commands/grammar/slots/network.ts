import {
	type Address,
	ALL_MACHINES,
	type BridgePriority,
	type ConditionPart,
	cableAt,
	DEFAULT_COST,
	DEFAULT_PRIORITY,
	DEFAULT_SWITCH,
	ETH_MTU,
	type HeldPort,
	heldPorts,
	holdsNic,
	isNameFault,
	type LabState,
	lowestFreePorts,
	MAX_COST,
	MAX_DELAY_MS,
	MAX_PRIORITY,
	MAX_VLAN,
	type Machine,
	type MachineName,
	MIN_COST,
	MIN_MTU,
	MIN_VLAN,
	machineList,
	type NicRef,
	type NicSpec,
	nicLabel,
	nicPortsOf,
	nicsOf,
	type PathCost,
	type Place,
	PORTS,
	type PortNo,
	type PortRef,
	PRIORITY_STEP,
	parseCondition,
	parseCost,
	parsePriority,
	parseSwitchName,
	parseVlanId,
	plugsOf,
	portLabel,
	portName,
	type SwitchName,
	takenPorts,
	type VlanId,
	vlanList,
	vlanOf,
	vlanText,
	writeCondition,
} from "../../../model/index.ts";
import {
	type AddressFault,
	addressStr,
	ip4str,
	isAddressFault,
	NICS,
	type NicNo,
	nicName,
	parseAddress,
	parseNicName,
} from "../../../net/index.ts";
import type { Suggestion } from "../../types.ts";
import { type Live, list, Miss, type ReadContext, readList, suggestPart, type Value } from "../core.ts";
import {
	allowed,
	EVERY_MACHINE,
	machineSuggestion,
	matchMachines,
	nameFault,
	PHASE_REASON,
	readMachine,
	type Selection,
	wrongState,
} from "./machines.ts";

/** Cables as typed, expanded to the NICs they are plugged into. */
export interface CableSelection {
	readonly nics: readonly NicRef[];
	/** Those between switches, each by the port that named it. */
	readonly between: readonly PortRef[];
	readonly skipped: Selection["skipped"];
	readonly written: string;
}

/** What a NIC can be plugged into. */
const networksOf = (lab: LabState): readonly NicSpec["net"][] => [...lab.switches, "none"];

/** One part of `--net`, unless it names a switch that is not there. */
export function readNetwork(text: string, lab: LabState): NicSpec["net"] | null {
	return networksOf(lab).find((network) => network === text) ?? null;
}

/** `part` is the one that is not there, whatever else the list names. */
export function noNetwork({ verb, lab }: Pick<ReadContext, "verb" | "lab">, part: string): string {
	return `${verb} wants ${list(networksOf(lab), "or")} after --net, not ${part || "nothing"}.`;
}

/** A name for a switch that is not there yet. Whether it is free is the verb's to say. */
export function newSwitch(): Value<SwitchName> {
	return {
		kind: "positional",
		label: "name",
		noun: "a name for the switch such as lan",
		about:
			"The switch's name, which no machine or switch has: lowercase letters, digits and hyphens, such as lan. Left out, switch and a number.",
		read(text, { verb }) {
			const name = parseSwitchName(text);
			return isNameFault(name) ? new Miss(nameFault(text, name, verb, "lan"), undefined, false) : name;
		},
		suggest: () => [],
		format: (name) => name,
		schema: { type: "string" },
	};
}

/** The switch, unless it is not there or is the one that every lab has. */
function readAddedSwitch(text: string, { switches }: LabState): SwitchName | Miss {
	const others = switches.filter((name) => name !== DEFAULT_SWITCH);
	const found = others.find((name) => name === text);
	if (found) return found;
	const instead = others.length === 0 ? "and the lab has no other switch" : `so use ${list(others, "or")}`;
	return text === DEFAULT_SWITCH
		? new Miss(`${DEFAULT_SWITCH} cannot be removed, ${instead}.`, undefined, false)
		: new Miss(
				others.length === 0
					? `No switch is called ${text}, and ${DEFAULT_SWITCH}, the only one, cannot be removed.`
					: `No switch is called ${text}, ${instead}.`,
			);
}

/** A switch that was added. */
export function addedSwitch(): Live<SwitchName, SwitchName> {
	return {
		kind: "positional",
		label: "switch",
		noun: "a switch such as lan",
		about: `A switch's name, such as lan. ${DEFAULT_SWITCH} stays.`,
		read: (text, { lab }) => readAddedSwitch(text, lab),
		resolve: (name, { lab }) => readAddedSwitch(name, lab),
		suggest: (_typed, { lab }) =>
			lab.switches
				.filter((name) => name !== DEFAULT_SWITCH)
				.map((name) => ({
					insert: name,
					label: name,
					detail: portsTaken(lab, name),
				})),
		format: (name) => name,
		schema: { type: "string" },
	};
}

/** `lan:3`, `lan:5 or wan:1`, for the ports of the cables that could be meant. */
function portsWith(held: readonly (readonly [SwitchName, HeldPort])[]): string {
	return list(
		held.map(([on, { port }]) => portName({ switch: on, port })),
		"or",
	);
}

/** Every port that a cable between switches is in, lowest first on each switch. */
function switchCablePorts(lab: LabState): readonly (readonly [SwitchName, HeldPort])[] {
	return lab.switches.flatMap((on) =>
		heldPorts(lab, on).flatMap((held) => (holdsNic(held) ? [] : [[on, held] as const])),
	);
}

/** A port that something is in, and what is in it. */
export interface UsedPort {
	readonly ref: PortRef;
	readonly held: HeldPort;
}

/** The port, when it names one of a switch that is there and something is in it. */
function readHeldPort(text: string, lab: LabState): UsedPort | Miss | null {
	const colon = text.indexOf(":");
	const on = lab.switches.find((name) => name === (colon < 0 ? text : text.slice(0, colon)));
	if (!on) return null;
	const all = heldPorts(lab, on);
	const cabled = all.map((held) => [on, held] as const);
	if (colon < 0) {
		const instead =
			all.length === 0 ? "and nothing is plugged into it" : `so name a port with a cable in it: ${portsWith(cabled)}`;
		return new Miss(`${on} is a switch, ${instead}.`, undefined, false);
	}
	const place = readPlace(text, lab);
	if (place instanceof Miss) return place;
	const held = all.find((other) => other.port === place.port);
	if (place.port !== null && held) return { ref: { switch: on, port: place.port }, held };
	const instead = all.length === 0 ? `and nothing is plugged into ${on}` : `so use ${portsWith(cabled)}`;
	return new Miss(`${text} has no cable, ${instead}.`, undefined, false);
}

/** The port, when a cable between switches is in it. */
function readSwitchCable(text: string, lab: LabState): PortRef | Miss {
	const read = readHeldPort(text, lab);
	if (read instanceof Miss) return read;
	if (read === null) {
		const place = readPlace(text, lab);
		return place instanceof Miss ? place : new Miss();
	}
	if (!holdsNic(read.held)) return read.ref;
	const nic = nicLabel(read.held.machine, read.held.nic);
	return new Miss(`${text} holds the cable of ${nic}, so use unplug ${nic}.`, undefined, false);
}

/** A port that something is in, by its name, or by the NIC whose cable is in it. */
function readPort(text: string, ctx: ReadContext): UsedPort | Miss {
	const read = readHeldPort(text, ctx.lab);
	if (read !== null) return read;
	const nic = readNic(text, ctx);
	if (nic instanceof Miss) return nic;
	const ref = nicPortsOf(nic.machine.life)[nic.nic];
	const held = ref && heldPorts(ctx.lab, ref.switch).find((other) => other.port === ref.port);
	if (ref && held) return { ref, held };
	const label = nicLabel(nic.machine, nic.nic);
	return new Miss(`${label} is in no port, so plug it into one first.`, undefined, false);
}

/** A port that something is in, named by itself or by the NIC in it. */
export function port(): Live<string, UsedPort> {
	return {
		kind: "positional",
		label: "port",
		noun: "a port such as lan:3, or the NIC in it such as node2",
		about: "A port that something is in (lan:3), or the NIC whose cable is in it (node2, node2:eth1).",
		read(text, ctx) {
			const read = readPort(text, ctx);
			return read instanceof Miss ? read : text;
		},
		resolve: readPort,
		suggest: (_typed, { lab }) =>
			lab.switches.flatMap((on) =>
				heldPorts(lab, on).map(({ port }): Suggestion => {
					const label = portName({ switch: on, port });
					return {
						insert: label,
						label,
						detail: `${portDetail(lab, on, port)} · ${vlanText(vlanOf(lab, { switch: on, port }))}`,
					};
				}),
			),
		format: (written) => written,
		schema: { type: "string" },
	};
}

const noVlan = (text: string): string => `${text} is no VLAN, so use one from ${MIN_VLAN} to ${MAX_VLAN}.`;

/** The VLANs that some port is in, or a trunk's native one, and 1. */
function vlansInUse(lab: LabState): readonly VlanId[] {
	const used = lab.portVlans.map(({ vlan }) => (vlan.mode === "access" ? vlan.vlan : vlan.native));
	return vlanList([MIN_VLAN as VlanId, ...used]);
}

export function vlanId(about: string, label = "vlan"): Value<VlanId> {
	return {
		kind: "positional",
		label,
		noun: `a VLAN ID from ${MIN_VLAN} to ${MAX_VLAN}`,
		about,
		read: (text) => parseVlanId(text) ?? new Miss(noVlan(text), undefined, false),
		suggest: (_typed, { lab }) => vlansInUse(lab).map((id) => ({ insert: String(id), label: String(id) })),
		format: String,
		schema: { type: "integer", minimum: MIN_VLAN, maximum: MAX_VLAN },
	};
}

/** A switch's priority in the spanning tree. */
export function priority(): Value<BridgePriority> {
	return {
		kind: "positional",
		label: "priority",
		noun: `a step of ${PRIORITY_STEP} from 0 to ${MAX_PRIORITY}`,
		about: `The switch's priority: a step of ${PRIORITY_STEP} from 0 to ${MAX_PRIORITY}, ${DEFAULT_PRIORITY} on a new switch. The lowest is the root.`,
		read: (text) =>
			parsePriority(text) ??
			new Miss(
				`${text} is no bridge priority, so use a step of ${PRIORITY_STEP} from 0 to ${MAX_PRIORITY}, such as 4096.`,
				undefined,
				false,
			),
		suggest: () => [0, 4096, DEFAULT_PRIORITY, MAX_PRIORITY].map((n) => ({ insert: String(n), label: String(n) })),
		format: String,
		schema: { type: "integer", minimum: 0, maximum: MAX_PRIORITY, multipleOf: PRIORITY_STEP },
	};
}

/** What a port adds to the way to the root through it. */
export function cost(): Value<PathCost> {
	return {
		kind: "positional",
		label: "cost",
		noun: `a whole number from ${MIN_COST} to ${MAX_COST}`,
		about: `The port's cost: a whole number from ${MIN_COST} to ${MAX_COST}, ${DEFAULT_COST} on a new port.`,
		read: (text) =>
			parseCost(text) ??
			new Miss(`${text} is no port cost, so use a whole number from ${MIN_COST} to ${MAX_COST}.`, undefined, false),
		suggest: () => [DEFAULT_COST, 200_000].map((n) => ({ insert: String(n), label: String(n) })),
		format: String,
		schema: { type: "integer", minimum: MIN_COST, maximum: MAX_COST },
	};
}

export const ALL_VLANS = "all";

/** The VLANs a trunk allows: a comma list, or all of them. */
export function vlans(about: string): Value<readonly VlanId[] | typeof ALL_VLANS> {
	return {
		kind: "positional",
		label: "vlan,...",
		noun: "VLAN IDs such as 10,20, or all",
		about,
		read(text) {
			if (text === ALL_VLANS) return ALL_VLANS;
			const ids = readList(
				text,
				(part) => parseVlanId(part) ?? new Miss(part === "" ? undefined : noVlan(part), undefined, part === ""),
			);
			return ids instanceof Miss ? ids : vlanList(ids);
		},
		suggest: (_typed, { lab }) => [
			{ insert: ALL_VLANS, label: ALL_VLANS, detail: "every VLAN" },
			...vlansInUse(lab).map((id) => ({ insert: String(id), label: String(id) })),
		],
		format: (ids) => (ids === ALL_VLANS ? ALL_VLANS : ids.join(",")),
		schema: { type: "string" },
	};
}

/** A cable between two switches, by either of the ports it is in. */
export function switchCable(): Live<string, PortRef> {
	return {
		kind: "positional",
		label: "switch:port",
		noun: "a port that a cable between switches is in, such as lan:3",
		about: "A port that the cable is in (lan:3). Either of its two ports names it.",
		read(text, { lab }) {
			const read = readSwitchCable(text, lab);
			return read instanceof Miss ? read : text;
		},
		resolve: (text, { lab }) => readSwitchCable(text, lab),
		suggest: (_typed, { lab }) => switchCableSuggestions(lab),
		format: (written) => written,
		schema: { type: "string" },
	};
}

function switchCableSuggestions(lab: LabState): readonly Suggestion[] {
	return switchCablePorts(lab).map(([on, held]) => {
		const label = portName({ switch: on, port: held.port });
		return { insert: label, label, detail: portDetail(lab, on, held.port) };
	});
}

/** What one part of a list of cables names. */
type CablePart =
	| { readonly kind: "nic"; readonly ref: NicRef }
	| { readonly kind: "between"; readonly ref: PortRef }
	| { readonly kind: "skipped"; readonly name: MachineName; readonly reason: string };

function cablesIn(part: string, ctx: ReadContext): readonly CablePart[] | Miss {
	const port = readHeldPort(part, ctx.lab);
	if (port instanceof Miss) return port;
	if (port !== null) {
		const { ref, held } = port;
		if (!holdsNic(held)) return [{ kind: "between", ref }];
		const { machine, nic } = held;
		return allowed(machine, ctx)
			? [{ kind: "nic", ref: { machine: machine.name, nic } }]
			: [{ kind: "skipped", name: machine.name, reason: PHASE_REASON[machine.life.phase] }];
	}
	const colon = part.indexOf(":");
	const named = colon < 0 ? part : part.slice(0, colon);
	const asked = colon < 0 ? null : part.slice(colon + 1);
	if (named === "" || asked === "") return new Miss();
	const matched = matchMachines(ctx.lab, named);
	if (matched instanceof Miss) return new Miss(matched.message, { start: 0, end: named.length });
	const nic = asked === null ? null : parseNicName(asked);
	if (asked !== null && nic === null && named !== matched[0]?.name) {
		return new Miss(`No NIC is called ${asked}, so use ${list(NICS.map(nicName), "or")}.`, undefined, false);
	}
	const parts: CablePart[] = [];
	for (const m of matched) {
		const has = nicsOf(ctx.lab, m.name);
		const refs = asked === null ? has : has.filter((ref) => ref.nic === nic);
		if (!allowed(m, ctx)) {
			parts.push({ kind: "skipped", name: m.name, reason: PHASE_REASON[m.life.phase] });
		} else if (refs.length > 0) {
			for (const ref of refs) parts.push({ kind: "nic", ref });
		} else if (named === m.name) {
			return new Miss(noNic(m.name, String(asked), has), undefined, false);
		} else {
			parts.push({ kind: "skipped", name: m.name, reason: `no ${asked}` });
		}
	}
	return parts;
}

/**
 * Cables, named by the machine or by one of its NICs: `node2`, `node2:eth1`,
 * and the lists, globs and `all` that `machines` takes. A machine alone is
 * every NIC it has. A port that a cable is in names that cable, which is how
 * one between two switches is named: `lan:3`.
 */
export function cables(): Live<CableSelection, CableSelection> {
	return {
		kind: "positional",
		label: "machines",
		noun: "machines such as node1,node3:eth1 or all",
		about:
			"A machine (node2) for all its cables, a NIC (node2:eth1), the port a cable is in (lan:3), a comma list, a glob (node*) or all.",
		read(text, ctx) {
			const parts = readList(text, (part) => cablesIn(part, ctx));
			if (parts instanceof Miss) return parts;
			const picked = new Map<string, NicRef>();
			const between: PortRef[] = [];
			const skipped: { name: MachineName; reason: string }[] = [];
			for (const part of parts.flat()) {
				if (part.kind === "nic") {
					picked.set(`${part.ref.machine}:${part.ref.nic}`, part.ref);
				} else if (part.kind === "between") {
					const { ref } = part;
					if (!between.some((other) => cableAt(ctx.lab, other) === cableAt(ctx.lab, ref))) between.push(ref);
				} else if (!skipped.some((s) => s.name === part.name)) {
					skipped.push({ name: part.name, reason: part.reason });
				}
			}
			if (picked.size === 0 && between.length === 0) return wrongState(ctx, skipped);
			return { nics: [...picked.values()], between, skipped, written: text };
		},
		resolve(selection, ctx) {
			for (const { machine } of selection.nics) {
				const m = readMachine(machine, ctx);
				if (m instanceof Miss) return m;
			}
			return selection;
		},
		suggest: (typed, ctx) =>
			suggestPart(
				typed,
				(listed) => [
					...machineList(ctx.lab)
						.filter((m) => allowed(m, ctx) && !listed.includes(m.name))
						.flatMap((m) => {
							const nics = nicsOf(ctx.lab, m.name);
							return [
								machineSuggestion(m),
								...(nics.length > 1 ? nics : []).map(({ nic }): Suggestion => {
									const label = `${m.name}:${nicName(nic)}`;
									return { insert: label, label, detail: plugDetail(ctx.lab, m, nic), hue: m.hue };
								}),
							];
						}),
					...switchCableSuggestions(ctx.lab).filter(({ label }) => !listed.includes(label)),
				],
				EVERY_MACHINE,
			),
		format: (s) => s.written,
		schema: { type: "string" },
	};
}

/** One NIC of a machine. */
export interface ChosenNic {
	readonly machine: Machine;
	readonly nic: NicNo;
}

/** One NIC, named by itself or by a machine that has no other. */
function readNic(text: string, ctx: ReadContext): ChosenNic | Miss {
	if (text === ALL_MACHINES || /[*,]/.test(text)) {
		return new Miss(`${ctx.verb} takes one NIC at a time, such as node2 or node2:eth1, not ${text}.`, undefined, false);
	}
	const colon = text.indexOf(":");
	const end = colon < 0 ? text.length : colon;
	const machine = readMachine(text.slice(0, end), ctx);
	if (machine instanceof Miss) return new Miss(machine.message, { start: 0, end }, machine.fixable);
	const has = nicsOf(ctx.lab, machine.name);
	if (colon < 0) {
		const [only, ...more] = has;
		if (more.length === 0) return { machine, nic: only.nic };
		const names = list(
			has.map(({ nic }) => `${machine.name}:${nicName(nic)}`),
			"or",
		);
		return new Miss(`${machine.name} has ${has.length} NICs, so use ${names}.`, undefined, false);
	}
	const asked = text.slice(colon + 1);
	const named = has.find(({ nic }) => nicName(nic) === asked);
	return named ? { machine, nic: named.nic } : new Miss(noNic(machine.name, asked, has), undefined, false);
}

function noNic(machine: MachineName, asked: string, has: readonly NicRef[]): string {
	const names = list(
		has.map(({ nic }) => nicName(nic)),
		"or",
	);
	return asked === ""
		? `${machine}: names no NIC, so use ${names}.`
		: `${machine} has no NIC called ${asked}, so use ${names}.`;
}

export function nic(): Live<string, ChosenNic> {
	return {
		kind: "positional",
		label: "nic",
		noun: "a NIC such as node2:eth1, or a machine that has one",
		about: "A NIC (node2:eth1), or the name of a machine that has only one (node2).",
		read(text, ctx) {
			const read = readNic(text, ctx);
			return read instanceof Miss ? read : text;
		},
		resolve: readNic,
		suggest(_typed, ctx) {
			return machineList(ctx.lab)
				.filter((m) => allowed(m, ctx))
				.flatMap((m) =>
					nicsOf(ctx.lab, m.name).map(({ nic }, _at, { length }): Suggestion => {
						const insert = length === 1 ? m.name : `${m.name}:${nicName(nic)}`;
						return { insert, label: insert, detail: plugDetail(ctx.lab, m, nic), hue: m.hue };
					}),
				);
		},
		format: (written) => written,
		schema: { type: "string" },
	};
}

/** A switch, or one of its ports as `portName` writes it. */
function readPlace(text: string, lab: LabState): Place | Miss {
	const colon = text.indexOf(":");
	const end = colon < 0 ? text.length : colon;
	const named = text.slice(0, end);
	const on = lab.switches.find((name) => name === named);
	if (!on) {
		const why =
			named === "none"
				? "none is no switch, so use unplug to take the cable out."
				: `${named === "" ? `${text} names no switch` : `No switch is called ${named}`}, so use ${list(lab.switches, "or")}.`;
		return new Miss(why, { start: 0, end }, named !== "none");
	}
	if (colon < 0) return { switch: on, port: null };
	const port = PORTS.find((no) => String(no) === text.slice(colon + 1));
	if (port) return { switch: on, port };
	const [first, last] = [PORTS[0], PORTS[PORTS.length - 1]].map((no) => portName({ switch: on, port: no }));
	return new Miss(`${text} is no port, so use one from ${first} to ${last}.`, undefined, false);
}

export const portsTaken = (lab: LabState, on: SwitchName): string =>
	`${takenPorts(lab, on).size} of ${PORTS.length} ports taken`;

/** Where a cable goes. */
export function place(): Live<string, Place> {
	return {
		kind: "positional",
		label: "switch[:port]",
		noun: "a switch or a port such as lan:3",
		about: "A switch (lan) for its lowest free port, or one of its ports (lan:3).",
		read(text, { lab }) {
			const read = readPlace(text, lab);
			return read instanceof Miss ? read : text;
		},
		resolve: (text, { lab }) => readPlace(text, lab),
		suggest(typed, { lab }) {
			const on = lab.switches.find((name) => typed.startsWith(`${name}:`));
			if (!on) return lab.switches.map((name) => ({ insert: name, label: name, detail: portsTaken(lab, name) }));
			return lowestFreePorts(lab, on, PORTS.length).map((port) => {
				const insert = portName({ switch: on, port });
				return { insert, label: insert, detail: "free" };
			});
		},
		format: (written) => written,
		schema: { type: "string" },
	};
}

/** The switches that a line names, each once, in the order of the lab's. */
export interface SwitchSelection {
	readonly switches: readonly SwitchName[];
	readonly written: string;
}

/** `lan`, `switch0,lan` or `all`. */
export function switches(): Value<SwitchSelection> {
	return {
		kind: "positional",
		label: "switches",
		noun: "switches such as switch0,lan or all",
		about: "One switch (lan), a comma list (switch0,lan) or all.",
		read(text, { lab }) {
			if (text === ALL_MACHINES) return { switches: lab.switches, written: text };
			const named = readList(text, (part) => {
				const on = lab.switches.find((name) => name === part);
				if (on) return on;
				const instead = `so use ${list([...lab.switches, ALL_MACHINES], "or")}`;
				return part === "" ? new Miss() : new Miss(`No switch is called ${part}, ${instead}.`);
			});
			if (named instanceof Miss) return named;
			return { switches: lab.switches.filter((name) => named.includes(name)), written: text };
		},
		suggest: (typed, { lab }) =>
			suggestPart(
				typed,
				(listed) =>
					lab.switches
						.filter((name) => !listed.includes(name))
						.map((name) => ({ insert: name, label: name, detail: portsTaken(lab, name) })),
				{ insert: ALL_MACHINES, label: ALL_MACHINES, detail: "every switch" },
			),
		format: (selection) => selection.written,
		schema: { type: "string" },
	};
}

/** What each NIC is plugged into: one answer for all of them, or a comma list with one for each. */
export function networks(): Value<string> {
	return {
		kind: "positional",
		label: "network,...",
		noun: `a switch such as ${DEFAULT_SWITCH}, or none`,
		about: `A switch or none for every NIC, or a comma list with one for each, eth0 first, such as ${DEFAULT_SWITCH},none. A NIC with none boots unplugged.`,
		read(text, ctx) {
			const read = readList(text, (part) => readNetwork(part, ctx.lab) ?? new Miss(noNetwork(ctx, part)));
			return read instanceof Miss ? read : text;
		},
		suggest: (typed, { lab }) =>
			suggestPart(typed, () => networksOf(lab).map((network) => ({ insert: network, label: network }))),
		format: (written) => written,
		schema: { type: "string" },
	};
}

function addressFault(part: string, fault: AddressFault): string {
	switch (fault.kind) {
		case "unreadable":
			return `--addr wants an address with its prefix, such as 10.1.0.1/24, or none, not ${part || "nothing"}.`;
		case "prefix":
			return `--addr ${part} needs a prefix from 1 to 32, as in ${ip4str(fault.ip)}/24.`;
		case "reserved":
			return `--addr ${part} is not an address a NIC can have, so use one such as 10.1.0.1/24.`;
		case "network":
		case "broadcast": {
			const what = fault.kind === "network" ? "names its whole subnet" : "is its subnet's broadcast address";
			return `--addr ${part} ${what}, so use one from ${ip4str(fault.first)} to ${ip4str(fault.last)}.`;
		}
	}
}

/** The address of each NIC, eth0 first, or `none`. Null is what no option says: the lab's own choice. */
export function addresses(): Value<readonly (Address | null)[] | null> {
	return {
		kind: "positional",
		label: "address,...",
		noun: "addresses such as 10.1.0.1/24,none",
		about:
			"Each NIC's address, eth0 first, such as 10.1.0.1/24,none. none leaves it up without one. Left out, eth0 has one in 10.88.0.0/24. Needs count 1.",
		read(text) {
			return readList(text, (part) => {
				if (part === "none") return null;
				const address = parseAddress(part);
				if (!isAddressFault(address)) return address;
				return new Miss(addressFault(part, address), undefined, address.kind === "unreadable");
			});
		},
		suggest: (typed) => suggestPart(typed, () => [{ insert: "none", label: "none", detail: "up, with no address" }]),
		format: (list) => (list ?? []).map((address) => (address ? addressStr(address) : "none")).join(","),
		schema: { type: "string" },
	};
}

interface ConditionSlot {
	readonly label: string;
	readonly noun: string;
	readonly about: string;
	/** What would work, after `<text> is no <thing>, so use `. */
	readonly instead: string;
	readonly offered: readonly string[];
	readonly schema: Value<unknown>["schema"];
}

const CONDITION_SLOTS: Readonly<Record<ConditionPart, ConditionSlot>> = {
	delay: {
		label: "time",
		noun: "a delay such as 100ms",
		about: `How long each frame takes to cross the cable, in each direction: 100ms or 1.5s, up to ${MAX_DELAY_MS / 1000} s. 0 takes the delay away.`,
		instead: `delay, so use one from 1ms to ${MAX_DELAY_MS / 1000}s in whole milliseconds, such as 100ms, or 0 for none`,
		offered: ["10ms", "100ms", "1s", "0"],
		schema: { type: "string" },
	},
	loss: {
		label: "percent",
		noun: "a share of frames such as 20%",
		about: "The share of frames that the cable loses, in each direction: 20%, or 0.5%. 0 takes the loss away.",
		instead: "share of frames, so use one from 0 to 100%, such as 20%",
		offered: ["1%", "20%", "100%", "0"],
		schema: { type: "string" },
	},
	reorder: {
		label: "percent",
		noun: "a share of frames such as 25%",
		about:
			"The share of frames that skip the delay, and so arrive ahead of those sent before them: 25%. It needs a delay. 0 takes it away.",
		instead: "share of frames, so use one from 0 to 100%, such as 25%",
		offered: ["25%", "50%", "0"],
		schema: { type: "string" },
	},
	rate: {
		label: "rate",
		noun: "a rate such as 1mbit",
		about:
			"The most the cable carries each way, in bits a second: 1mbit, 500kbit. A frame that would wait behind 64 KiB is dropped. 0 takes the rate away.",
		instead: "rate, so use one from 1kbit to 10gbit, such as 1mbit, or 0 for none",
		offered: ["1mbit", "10mbit", "500kbit", "0"],
		schema: { type: "string" },
	},
	mtu: {
		label: "bytes",
		noun: "an MTU such as 1400",
		about: `The longest packet a frame on the cable can hold, in bytes, from ${MIN_MTU} to ${ETH_MTU}: a longer frame is dropped. ${ETH_MTU} is Ethernet's, and takes it away.`,
		instead: `MTU, so use one from ${MIN_MTU} to ${ETH_MTU} bytes, such as 1400`,
		offered: ["1400", "576", String(ETH_MTU)],
		schema: { type: "integer", minimum: MIN_MTU, maximum: ETH_MTU },
	},
};

/** One of a cable's conditions, as a number. Null is what no option says: the cable keeps what it has. */
export function condition(part: ConditionPart): Value<number | null> {
	const { label, noun, about, instead, offered, schema } = CONDITION_SLOTS[part];
	return {
		kind: "positional",
		label,
		noun,
		about,
		read: (text) => parseCondition(part, text) ?? new Miss(`${text} is no ${instead}.`, undefined, false),
		suggest: () => offered.map((text) => ({ insert: text, label: text })),
		format: (value) => (value === null ? "" : writeCondition(part, value)),
		schema,
	};
}

/** What a port's cable goes to, and whether it is cut. */
export function portDetail(lab: LabState, on: SwitchName, port: PortNo): string {
	const held = heldPorts(lab, on).find((other) => other.port === port);
	if (!held) return "no cable";
	if (!holdsNic(held)) return `cable to ${portName(held.far)} · ${held.link === "cut" ? "down" : "up"}`;
	const { machine, nic } = held;
	const plug = plugsOf(machine.life)[nic];
	return `${nicLabel(machine, nic)} · ${plug?.kind === "port" && plug.link === "cut" ? "down" : "up"}`;
}

/** What a NIC's cable is in, and whether it is cut. */
export function plugDetail(lab: LabState, m: Machine, nic: NicNo): string {
	const plug = plugsOf(m.life)[nic];
	if (plug?.kind !== "port") return "no cable";
	return `${portLabel(lab, plug.port)} · ${plug.link === "up" ? "up" : "down"}`;
}
