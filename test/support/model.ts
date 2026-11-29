// Lab states for tests, each built through `update`, the way the app builds state.

import { planRestore } from "../../src/model/checkpoints.ts";
import { parseGiB } from "../../src/model/disks.ts";
import { isNameFault, parseCheckpointName, parseChosenName, parseSwitchName } from "../../src/model/identity.ts";
import { planBoot, planSpawn } from "../../src/model/machines.ts";
import { isPlanError } from "../../src/model/topology.ts";
import {
	type Address,
	type AgentCall,
	type CheckpointName,
	type CommandEvent,
	DEFAULT_SWITCH,
	type Effect,
	type GiB,
	type ImageInfo,
	type LabEvent,
	type LabState,
	type Machine,
	type MachineName,
	type Next,
	type NicRef,
	type NicSpec,
	type Place,
	type RuntimeEvent,
	type SessionId,
	type Source,
	type SpawnRequest,
	type SwitchName,
} from "../../src/model/types.ts";
import { initialState, update } from "../../src/model/update.ts";
import { planLink, planPlug } from "../../src/model/wiring.ts";
import { isAddressFault, parseAddress } from "../../src/net/index.ts";

export const IMAGES: readonly ImageInfo[] = [
	{ name: "alpine", label: "alpine 3.24" },
	{ name: "debian", label: "debian" },
];

/** Room for three columns and two rows. */
export const WIDE = { width: 1300, height: 500 };

/** In a browser that took the tools. */
export const emptyLab = (
	area: { width: number; height: number } = WIDE,
	images: readonly ImageInfo[] = IMAGES,
): LabState => run(initialState(images, area), { type: "agent/webmcp", webmcp: { kind: "registered" } });

export function run(state: LabState, ...events: readonly LabEvent[]): LabState {
	return events.reduce((s, event) => update(s, event).state, state);
}

export function effectsOf(state: LabState, ...events: readonly LabEvent[]): Effect[] {
	const effects: Effect[] = [];
	let s = state;
	for (const event of events) {
		const step = update(s, event);
		effects.push(...step.effects);
		s = step.state;
	}
	return effects;
}

export interface SpawnOptions {
	/** Each NIC's network. One value, or one for each NIC, eth0 first. */
	readonly net?: NicSpec["net"] | readonly NicSpec["net"][];
	/** Each NIC's address, or null for none. The lab chooses when it is left out. */
	readonly addr?: readonly (string | null)[];
	readonly gateway?: boolean;
	readonly name?: string;
	readonly image?: string;
	readonly memMiB?: number;
	/** The size of each extra disk. */
	readonly extra?: readonly number[];
	readonly at?: number;
}

export function address(text: string): Address {
	const read = parseAddress(text);
	if (isAddressFault(read)) throw new Error(`${text}: ${read.kind}`);
	return read;
}

export function gib(size: number): GiB {
	const read = parseGiB(size);
	if (read === null) throw new Error(`no disk of ${size} GiB`);
	return read;
}

export function named(text: string): MachineName {
	const name = parseChosenName(text);
	if (isNameFault(name)) throw new Error(`${text}: ${name.kind}`);
	return name;
}

export function switchNamed(text: string): SwitchName {
	const name = parseSwitchName(text);
	if (isNameFault(name)) throw new Error(`${text}: ${name.kind}`);
	return name;
}

/** The lab with these switches beside the default one. */
export function withSwitches(state: LabState, ...names: readonly SwitchName[]): LabState {
	return { ...state, switches: [DEFAULT_SWITCH, ...names] };
}

export function spawnRequest(options: SpawnOptions = {}): SpawnRequest {
	const { addr, image = "alpine", memMiB = 256 } = options;
	const nets = [options.net ?? DEFAULT_SWITCH].flat();
	return {
		image,
		...(options.name === undefined ? {} : { name: named(options.name) }),
		memMiB,
		disks: { root: "4", extra: (options.extra ?? []).map(gib) },
		gateway: options.gateway ?? nets[0] !== "none",
		nics: nets.map((net, nic) => {
			if (addr === undefined) return { net, address: nic === 0 ? "default" : null };
			const chosen = addr[nic];
			return { net, address: chosen === null ? null : address(chosen) };
		}),
	};
}

export function spawnEvent(state: LabState, count: number, options: SpawnOptions = {}): CommandEvent {
	const plan = planSpawn(state, count, spawnRequest(options));
	if (isPlanError(plan)) throw new Error(`cannot plan the spawn: ${JSON.stringify(plan)}`);
	return { type: "cmd/spawn", plan, at: options.at ?? state.now };
}

export function bootEvent(state: LabState, machine: MachineName, at: number = state.now): CommandEvent {
	const plan = planBoot(state, [machine]);
	if (isPlanError(plan)) throw new Error(`cannot plan the boot: ${JSON.stringify(plan)}`);
	return { type: "cmd/boot", machines: plan, at };
}

export const power = (next: Next, ...machines: readonly MachineName[]): CommandEvent => ({
	type: "cmd/power",
	machines,
	next,
});

export function checkpointed(text: string): CheckpointName {
	const name = parseCheckpointName(text);
	if (!name) throw new Error(`${text} is no checkpoint's name`);
	return name;
}

export const checkpoint = (machine: MachineName, name: string): CommandEvent => ({
	type: "cmd/checkpoint",
	machine,
	name: checkpointed(name),
});

export const isSaved = (machine: MachineName, set: number, attempt = 1, bytes = 2 ** 20): RuntimeEvent => ({
	type: "checkpoint/saved",
	machine,
	attempt,
	set,
	bytes,
});

export const isRestored = (machine: MachineName, set: number, attempt = 2, at = 0): RuntimeEvent => ({
	type: "checkpoint/restored",
	machine,
	attempt,
	set,
	at,
});

/** Back to the checkpoint whose set has that number. */
export function restoreEvent(state: LabState, machine: MachineName, set: number): CommandEvent {
	const plan = planRestore(state, machine, set);
	if (plan === null || isPlanError(plan)) throw new Error(`cannot plan the restore: ${JSON.stringify(plan)}`);
	return { type: "cmd/restore", plan };
}

export const hasHalted = (
	machine: MachineName,
	next: Next,
	attempt = 1,
	closed: readonly SessionId[] = [],
): RuntimeEvent => ({ type: "vm/halted", machine, attempt, next, closed });

export function linkEvent(state: LabState, up: boolean, ...cables: readonly (MachineName | NicRef)[]): CommandEvent {
	const changes = planLink(state, cables, up);
	if (isPlanError(changes)) throw new Error(`cannot plan the link change: ${JSON.stringify(changes)}`);
	return { type: "cmd/link", changes, cause: "bar" };
}

export function plugEvent(state: LabState, nic: NicRef, to: Place | null): CommandEvent {
	const plan = to === null ? { ...nic, to } : planPlug(state, nic, to);
	if (isPlanError(plan)) throw new Error(`cannot plan the plug: ${JSON.stringify(plan)}`);
	return { type: "cmd/plug", plan, cause: "bar" };
}

export const isReady = (machine: MachineName, attempt = 1, bootMs = 3582): RuntimeEvent => ({
	type: "vm/ready",
	machine,
	attempt,
	bootMs,
});

export const hasFailed = (machine: MachineName, attempt = 1, reason = "Kernel panic."): RuntimeEvent => ({
	type: "vm/failed",
	machine,
	attempt,
	reason,
});

export const hasStopped = (machine: MachineName, attempt = 1, clean = true, at = 0): RuntimeEvent => ({
	type: "vm/stopped",
	machine,
	attempt,
	clean,
	at,
});

export const remove = (...machines: readonly MachineName[]): CommandEvent => ({
	type: "cmd/remove",
	machines,
	cause: "bar",
});

export const logged = (line: string, source: Source, at = 0): CommandEvent => ({
	type: "cmd/logged",
	line,
	source,
	at,
	outcome: "ok",
	window: null,
});

export const agentCall = (id: number, at: number, overrides: Partial<AgentCall> = {}): AgentCall => ({
	id,
	tool: "machines_list",
	line: "ls",
	status: "done",
	preview: null,
	actionLabel: null,
	result: null,
	at,
	via: "webmcp",
	...overrides,
});

/** node1..node<count>, all ready and plugged into ports 1..count. */
export function labWith(count: number, area: { width: number; height: number } = WIDE): LabState {
	let state = emptyLab(area);
	state = run(state, spawnEvent(state, count));
	return run(state, ...state.rail.map((name) => isReady(name)));
}

export function machine(state: LabState, name: MachineName): Machine {
	const found = state.machines[name];
	if (!found) throw new Error(`no ${name} in the lab`);
	return found;
}
