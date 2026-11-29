// A machine's life in the lab: planning a spawn or a boot, booting, its first prompt, stopping, failing and removal.

import { defaultAddress, defaultName, GATEWAY_SUBNETS, MAX_NODE, type NicNo, subnetsOverlap } from "../net/index.ts";
import { FIRST_SETS } from "./disks.ts";
import { identity } from "./identity.ts";
import { without } from "./record.ts";
import { closedWithIt, shellsClosed } from "./sessions.ts";
import { andThen, later, put, step } from "./step.ts";
import {
	ACCEPTS,
	addressed,
	claimPorts,
	hostsFor,
	isPlanError,
	machineList,
	nameHolder,
	nicPortsOf,
	onAttempt,
	plugsOf,
	portsOf,
	savingOf,
} from "./topology.ts";
import {
	BOOT_TIMEOUT_MS,
	type BootPlan,
	type Cause,
	type Checkpoint,
	type CheckpointName,
	type DiskCopy,
	type DiskSets,
	type Effect,
	HUES,
	type HueNo,
	type LabState,
	MAX_MACHINES,
	type Machine,
	type MachineName,
	type MachineSpec,
	type Next,
	type NicRef,
	type Phase,
	type PlanError,
	type Plug,
	type RestorePlan,
	type SessionId,
	SHUTDOWN_MS,
	type SpawnPlan,
	type SpawnRequest,
	type Step,
	type StopHow,
} from "./types.ts";
import { attachEffects, linksDown, pluggedNics, plugInto } from "./wiring.ts";

const FAILS: readonly Phase[] = ["booting", "ready", "stopping", "restoring"];
const BOOT_TIMEOUT_REASON = `No prompt after ${BOOT_TIMEOUT_MS / 1000} s.`;
/** What a stop that the guest did not finish leaves to say. */
export const FORCED_STOP = `It did not shut down in ${SHUTDOWN_MS / 1000} s, so it was stopped, and what it had not written to disk may be lost.`;

/** The phases in which a machine has a worker, which is what holds its memory. */
const RUNS: readonly Phase[] = ["booting", "ready", "stopping"];

/** The memory that the machines hold now, in MiB: what each was given, for those that run. */
export function memoryGiven(machines: readonly Machine[]): number {
	return machines.reduce((sum, { life, spec }) => sum + (RUNS.includes(life.phase) ? spec.memMiB : 0), 0);
}

/**
 * A hue for each of `count` new machines, in palette order: one that no machine has while there is one, and
 * then the one that the fewest have. A machine holds its hue in every phase.
 */
export function nextHues(state: LabState, count: number): readonly HueNo[] {
	const held = new Map(HUES.map((hue) => [hue, 0]));
	const holders = (hue: HueNo): number => held.get(hue) ?? 0;
	for (const { hue } of machineList(state)) held.set(hue, holders(hue) + 1);
	return Array.from({ length: Math.max(0, count) }, () => {
		const hue = HUES.reduce((fewest, other) => (holders(other) < holders(fewest) ? other : fewest));
		held.set(hue, holders(hue) + 1);
		return hue;
	});
}

/**
 * What a spawn of `count` machines will be. Numbers come from the counter,
 * names from the request or the numbers, hues are the first free ones, ports
 * the lowest free ones of each NIC's switch, in machine and NIC order. The reducer applies this plan
 * and no other.
 */
export function planSpawn(state: LabState, count: number, request: SpawnRequest): SpawnPlan | PlanError {
	if (!state.images.some((image) => image.name === request.image))
		return { kind: "unknown-image", image: request.image };
	const used = state.rail.length;
	const numbers = MAX_NODE + 1 - state.nextN;
	const room = Math.max(0, Math.min(MAX_MACHINES - used, numbers));
	if (count > room)
		return {
			kind: "no-room",
			free: room,
			wanted: count,
			limit: numbers <= MAX_MACHINES - used ? "numbers" : "machines",
		};
	const names = Array.from({ length: count }, (_, i) => request.name ?? defaultName(state.nextN + i));
	for (const [i, name] of names.entries()) {
		const by = names.indexOf(name) < i ? "machine" : nameHolder(state, name);
		if (by) return { kind: "name-taken", name, by };
	}
	const nets = request.nics.map(({ net }) => net);
	const ports = claimPorts(
		state,
		names.flatMap(() => nets),
	);
	if (isPlanError(ports)) return ports;
	const machines = nextHues(state, count).map((hue, i): SpawnPlan["machines"][number] => ({
		identity: identity(state.nextN + i, names[i]),
		hue,
		ports: ports.slice(i * nets.length, (i + 1) * nets.length),
		spec: specFor(request, state.nextN + i),
	}));
	const held = new Map<number, NicRef>();
	const hold = (machine: MachineName, spec: MachineSpec) => {
		for (const { nic, address } of addressed(spec)) held.set(address.ip, { machine, nic });
	};
	for (const { name, spec } of machineList(state)) hold(name, spec);
	for (const { identity: id, spec } of machines) {
		const clash = addressClash(spec, held);
		if (clash) return clash;
		hold(id.name, spec);
	}
	return { machines, request };
}

function specFor({ name: _, ...hardware }: SpawnRequest, n: number): MachineSpec {
	return {
		...hardware,
		nics: hardware.nics.map(({ net, address }) => ({
			net,
			address: address === "default" ? defaultAddress(n) : address,
		})),
	};
}

/** Why the machine cannot have the addresses it asks for, or null when it can. */
export function addressClash(
	spec: MachineSpec,
	held: ReadonlyMap<number, NicRef>,
): Extract<PlanError, { kind: `address-${string}` }> | null {
	const own = addressed(spec);
	for (const [i, { nic, address }] of own.entries()) {
		const by = held.get(address.ip);
		if (by) return { kind: "address-taken", address, by };
		const subnet = spec.gateway ? GATEWAY_SUBNETS.find((kept) => subnetsOverlap(kept, address)) : undefined;
		if (subnet) return { kind: "address-gateway", address, subnet };
		const other = own.slice(i + 1).find((later) => subnetsOverlap(later.address, address));
		if (other) return { kind: "address-overlap", nics: [nic, other.nic] };
	}
	return null;
}

/** Those of the machines that are off or failed. */
export function planBoot(state: LabState, names: readonly MachineName[]): readonly BootPlan[] | PlanError {
	const machines = [...new Set(names)]
		.flatMap((name) => state.machines[name] ?? [])
		.filter(({ life }) => savingOf(life) === null);
	const failed = machines.filter((machine) => machine.life.phase === "failed");
	const ports = claimPorts(
		state,
		failed.flatMap(({ spec }) => spec.nics.map(({ net }) => net)),
	);
	if (isPlanError(ports)) return ports;
	let claimed = 0;
	return machines.flatMap(({ name, life, spec }): BootPlan[] => {
		if (life.phase === "off") return [{ machine: name, ports: nicPortsOf(life) }];
		if (life.phase !== "failed") return [];
		const from = claimed;
		claimed += spec.nics.length;
		return [{ machine: name, ports: ports.slice(from, claimed) }];
	});
}

/** Both are plain data that one planner laid out. */
export function samePlan(a: SpawnPlan["machines"] | readonly BootPlan[] | RestorePlan, b: typeof a): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export function bootEffect({ n, name, mac, spec, life, sets }: Machine, state: LabState): Effect {
	return {
		type: "vm/boot",
		machine: name,
		attempt: life.attempt,
		config: { identity: { n, name, mac }, spec, set: sets.live, hosts: hostsFor(state) },
	};
}

export function diskCopy(
	{ n, name, spec, life }: Machine,
	checkpoint: CheckpointName,
	from: number,
	to: number,
): DiskCopy {
	return { machine: name, attempt: life.attempt, n, extras: spec.disks.extra.length, checkpoint, from, to };
}

/** The machine on its way back to a checkpoint. A new attempt, so nothing its last guest says is about this. */
export function restoring(
	machine: Machine,
	from: Checkpoint,
	attempt: number,
	plugs: readonly Plug[],
	closed: readonly SessionId[],
): Machine {
	const set = machine.sets.next;
	return {
		...machine,
		sets: { ...machine.sets, next: set + 1 },
		unsaved: null,
		life: { phase: "restoring", attempt, from, set, percent: 0, plugs, closed },
	};
}

export function restoreEffects(machine: Machine): Effect[] {
	if (machine.life.phase !== "restoring") return [];
	const { from, set } = machine.life;
	return [{ type: "checkpoint/restore", copy: diskCopy(machine, from.name, from.set, set) }];
}

/**
 * Adds every row at once, all booting, each with its console open. A plan
 * that is no longer what `planSpawn` would say (a stale or repeated event) is
 * ignored, so allocation has one owner.
 */
export function spawn(state: LabState, plan: SpawnPlan, at: number): Step {
	const fresh = planSpawn(state, plan.machines.length, plan.request);
	if (isPlanError(fresh) || fresh.machines.length === 0 || !samePlan(fresh.machines, plan.machines)) return step(state);

	const nodes = fresh.machines.map(({ ports, ...machine }) => ({ ...machine, plugs: plugInto(ports) }));
	return bootMachines(state, nodes, state.nextN + nodes.length, at);
}

export interface BootNode {
	failure?: string;
	/** It is there, but it does not boot. */
	off?: boolean;
	sets?: DiskSets;
	/** A checkpoint it was going back to. */
	restore?: Checkpoint;
	identity: ReturnType<typeof identity>;
	hue: HueNo;
	spec: MachineSpec;
	plugs: readonly Plug[];
}

export function bootMachines(state: LabState, nodes: readonly BootNode[], nextN: number, at: number): Step {
	const machines = { ...state.machines };
	const sessions = { ...state.sessions };
	const added: Machine[] = [];
	for (const { identity: id, hue, spec, plugs, failure, off, restore, sets = FIRST_SETS } of nodes) {
		const tab: SessionId = `${id.name}:console`;
		const attempt = (state.departed[id.name]?.attempt ?? 0) + 1;
		const spawned: Machine = {
			...id,
			life:
				failure !== undefined
					? { phase: "failed", attempt, reason: failure }
					: off
						? { phase: "off", attempt, plugs }
						: { phase: "booting", attempt, since: at, stage: "", plugs },
			hue,
			spec,
			sessions: [tab],
			activeSession: tab,
			nextShell: 1,
			lastStop: null,
			sets,
			unsaved: null,
		};
		const machine = restore ? restoring(spawned, restore, attempt, plugs, []) : spawned;
		machines[id.name] = machine;
		sessions[tab] = { id: tab, machine: id.name, kind: "console", state: "open", shell: "unknown" };
		added.push(machine);
	}
	const next: LabState = {
		...state,
		now: later(state.now, at),
		nextN,
		machines,
		sessions,
		departedSwitches: state.departedSwitches.filter((name) => !(name in machines)),
		rail: [...state.rail, ...added.map((machine) => machine.name)],
	};
	const effects = added.flatMap((machine): Effect[] => [
		{ type: "screen/create", session: machine.activeSession },
		...attachEffects(machine),
		...(machine.life.phase === "booting" ? [bootEffect(machine, next)] : []),
		...restoreEffects(machine),
	]);
	return step(next, effects);
}

export function stage(state: LabState, name: MachineName, attempt: number, text: string): Step {
	const machine = onAttempt(state, name, attempt);
	if (machine?.life.phase !== "booting" || machine.life.stage === text) return step(state);
	return step(put(state, { ...machine, life: { ...machine.life, stage: text } }));
}

/** The first prompt. The links come up now, not at spawn, so a port's light means its NIC is up. */
export function ready(state: LabState, name: MachineName, attempt: number, bootMs: number): Step {
	const machine = onAttempt(state, name, attempt);
	if (machine?.life.phase !== "booting") return step(state);
	const { plugs } = machine.life;
	const next = put(state, { ...machine, life: { phase: "ready", attempt, bootMs, plugs } });
	const effects: Effect[] = [{ type: "announce", text: `${name} ready` }];
	const cause = machine.lastStop === null ? "runtime" : "power";
	for (const { nic, port, link } of pluggedNics(machine.life)) {
		if (link === "up") effects.push({ type: "link/set", port, machine: name, nic, up: true, cause });
	}
	effects.push({ type: "hosts/publish", hosts: hostsFor(next) });
	return step(next, effects);
}

/**
 * A boot that errs or times out, a guest that dies, or a checkpoint that cannot
 * be gone back to. The cables are withdrawn and the ports freed. The console
 * stays for scrolling back.
 */
export function fail(state: LabState, name: MachineName, attempt: number, reason: string): Step {
	const machine = onAttempt(state, name, attempt);
	if (!machine) return step(state);
	const { life } = machine;
	if (!FAILS.includes(life.phase)) return step(state);

	const alone = shellsClosed(state, machine);
	const effects: Effect[] = [
		...linksDown(machine, "runtime"),
		{ type: "vm/stop", machine: name, attempt, how: "save" },
	];
	for (const port of portsOf(life)) effects.push({ type: "port/detach", port });
	effects.push(...alone.effects);
	const [told, cut] = cutShort(alone.machine);
	effects.push({ type: "announce", text: [`${name} failed.`, reason, ...cut].filter(Boolean).join(" ") });
	const failed: Machine = { ...told, life: { phase: "failed", attempt, reason }, lastStop: null };
	return step(put(alone.state, failed), effects);
}

/** The machine told that the checkpoint it was saving will not be, and the words for it. */
function cutShort(machine: Machine): [Machine, string[]] {
	const saving = savingOf(machine.life);
	if (!saving) return [machine, []];
	const reason = `${machine.name} stopped before checkpoint ${saving.name} was saved.`;
	return [{ ...machine, unsaved: { set: saving.set, reason } }, [reason]];
}

/** The machine keeps its plugs, and its links until its worker is gone. */
function stopping(state: LabState, machine: Machine, next: Next, how: StopHow, ended: readonly SessionId[] = []): Step {
	const { name, life } = machine;
	const alone = shellsClosed(state, machine);
	const [, ...shells] = machine.sessions;
	const closed = [...new Set([...ended, ...shells])];
	const doing = next === "off" ? `${name} powering off` : `${name} rebooting`;
	const [told, cut] = cutShort(alone.machine);
	const after = [...closedWithIt(closed), ...cut];
	const said = after.length === 0 ? doing : [`${doing}.`, ...after].join(" ");
	return step(
		put(alone.state, {
			...told,
			life: {
				phase: "stopping",
				attempt: life.attempt,
				next,
				plugs: plugsOf(life),
				linked: life.phase === "ready",
				closed,
			},
		}),
		[
			{ type: "vm/stop", machine: name, attempt: life.attempt, how },
			...alone.effects,
			{ type: "announce", text: said },
		],
	);
}

/** The guest of each ready machine is asked to shut down. */
export function power(state: LabState, names: readonly MachineName[], next: Next): Step {
	let result = step(state);
	for (const name of new Set(names)) {
		result = andThen(result, (s) => {
			const machine = s.machines[name];
			const takes = machine && ACCEPTS[machine.life.phase].commands && !savingOf(machine.life);
			return takes ? stopping(s, machine, next, next) : step(s);
		});
	}
	return result;
}

/** The guest shut down by itself, and the disks have still to be saved. A machine that was told what comes next does that. */
export function halted(
	state: LabState,
	name: MachineName,
	attempt: number,
	next: Next,
	closed: readonly SessionId[],
): Step {
	const machine = onAttempt(state, name, attempt);
	if (machine?.life.phase !== "booting" && machine?.life.phase !== "ready") return step(state);
	return stopping(state, machine, next, "save", closed);
}

/** The worker is gone and has let go of its disks, so the machine can go on to what it was stopped for. */
export function stopped(state: LabState, name: MachineName, attempt: number, clean: boolean, at: number): Step {
	const machine = onAttempt(state, name, attempt);
	if (machine?.life.phase === "removing") return gone(state, machine);
	if (machine?.life.phase !== "stopping") return step(state);
	const { next, plugs, closed } = machine.life;
	const forced = clean ? [] : [FORCED_STOP];
	const now = next === "off" ? `${name} is off.` : `${name} is rebooting.`;
	const note = [now, ...closedWithIt(closed), ...forced].join(" ");
	const effects: Effect[] = [
		...linksDown(machine, "power"),
		{ type: "screen/note", session: machine.sessions[0], text: note },
	];
	const lastStop = clean ? "clean" : "forced";
	if (next === "reboot") {
		const booting = boot({ ...machine, lastStop }, plugs, at);
		const after = put({ ...state, now: later(state.now, at) }, booting);
		if (!clean) effects.push({ type: "announce", text: `${name} rebooting. ${FORCED_STOP}` });
		return step(after, [...effects, bootEffect(booting, after)]);
	}
	effects.push({ type: "announce", text: clean ? `${name} off` : `${name} off. ${FORCED_STOP}` });
	return step(put(state, { ...machine, life: { phase: "off", attempt, plugs }, lastStop }), effects);
}

/** A NIC that is gone from a guest that still runs. */
export function nicLost(state: LabState, name: MachineName, attempt: number, nic: NicNo, reason: string): Step {
	const machine = onAttempt(state, name, attempt);
	if (machine?.life.phase !== "ready" || machine.life.lost?.includes(nic)) return step(state);
	const lost = [...(machine.life.lost ?? []), nic];
	return step(put(state, { ...machine, life: { ...machine.life, lost } }), [
		{ type: "announce", text: `${name} lost a NIC. ${reason} Reboot it to have it back.` },
	]);
}

/** A boot is late when the clock says so. No timer exists that could fire on a later attempt. */
export function expireBoots(state: LabState): Step {
	let result = step(state);
	for (const { name, life } of machineList(state)) {
		if (life.phase !== "booting" || state.now - life.since < BOOT_TIMEOUT_MS) continue;
		const { attempt } = life;
		result = andThen(result, (s) => fail(s, name, attempt, BOOT_TIMEOUT_REASON));
	}
	return result;
}

export function remove(state: LabState, names: readonly MachineName[], cause: Cause): Step {
	let result = step(state);
	for (const name of new Set(names)) result = andThen(result, (s) => removeOne(s, name, cause));
	return result;
}

/** The links drop first, so neighbours see the machine leave. The ports are held until it is gone. */
function removeOne(state: LabState, name: MachineName, cause: Cause): Step {
	const machine = state.machines[name];
	if (!machine || !ACCEPTS[machine.life.phase].remove) return step(state);
	const { life } = machine;
	const removing: Machine = { ...machine, life: { phase: "removing", attempt: life.attempt, ports: nicPortsOf(life) } };
	return step(put(state, removing), [
		...linksDown(machine, cause),
		{ type: "vm/stop", machine: name, attempt: life.attempt, how: "drop" },
	]);
}

/** The record goes, and its hue and ports are free again. */
function gone(state: LabState, machine: Machine): Step {
	const { name } = machine;
	const { attempt } = machine.life;
	let sessions = state.sessions;
	for (const session of machine.sessions) sessions = without(sessions, session);
	const next: LabState = {
		...state,
		machines: without(state.machines, name),
		departed: { ...state.departed, [name]: { n: machine.n, attempt } },
		rail: state.rail.filter((other) => other !== name),
		sessions,
	};
	const effects = portsOf(machine.life).map((port): Effect => ({ type: "port/detach", port }));
	for (const session of machine.sessions) effects.push({ type: "screen/dispose", session });
	effects.push(
		{ type: "disks/delete", n: machine.n, sets: Array.from({ length: machine.sets.next }, (_, set) => set) },
		{ type: "hosts/publish", hosts: hostsFor(next) },
		{ type: "announce", text: `${name} removed` },
	);
	return step(next, effects);
}

/** Its next attempt: same name, hue, image, memory and disks. */
export function boot(machine: Machine, plugs: readonly Plug[], at: number): Machine {
	const attempt = machine.life.attempt + 1;
	return { ...machine, life: { phase: "booting", attempt, since: at, stage: "", plugs } };
}

/** Machines that are off or failed, on the planned ports. Ignored unless that is still the plan. */
export function bootStopped(state: LabState, plan: readonly BootPlan[], at: number): Step {
	const fresh = planBoot(
		state,
		plan.map(({ machine }) => machine),
	);
	if (isPlanError(fresh) || !samePlan(fresh, plan)) return step(state);
	let result = step(state);
	for (const { machine: name, ports } of fresh) {
		result = andThen(result, (s) => {
			const machine = s.machines[name];
			if (!machine) return step(s);
			// An off machine is plugged in already.
			const held = machine.life.phase === "off" ? machine.life.plugs : null;
			const booting = boot(machine, held ?? plugInto(ports), at);
			const next = put({ ...s, now: later(s.now, at) }, booting);
			return step(next, [...(held ? [] : attachEffects(booting)), bootEffect(booting, next)]);
		});
	}
	return result;
}
