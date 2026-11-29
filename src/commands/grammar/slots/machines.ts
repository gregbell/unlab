import {
	ALL_MACHINES,
	addressText,
	type GiB,
	isNameFault,
	type LabState,
	MAX_EXTRA_DISKS,
	MAX_EXTRA_GIB,
	MAX_NAME,
	type Machine,
	type MachineName,
	machineLink,
	machineList,
	type NameFault,
	type Phase,
	parseChosenName,
	parseGiB,
	parseSessionId,
	type SessionId,
} from "../../../model/index.ts";
import type { Suggestion } from "../../types.ts";
import {
	type Live,
	list,
	Miss,
	POSITIVE_INTEGER,
	type ReadContext,
	readList,
	suggestPart,
	type Value,
} from "../core.ts";
import { globMatch } from "../glob.ts";

/** A machines argument as typed, expanded against the lab when it was read. */
export interface Selection {
	readonly machines: readonly MachineName[];
	readonly skipped: readonly { readonly name: MachineName; readonly reason: string }[];
	readonly written: string;
}

/** The machines of a selection as the lab has them when the line is planned. */
export interface Selected {
	readonly machines: readonly Machine[];
	readonly skipped: Selection["skipped"];
}

/** The state a machine is in, as a reason to leave it out. */
export const PHASE_REASON: Readonly<Record<Phase, string>> = {
	booting: "still booting",
	ready: "ready",
	stopping: "stopping",
	restoring: "being restored",
	off: "off",
	failed: "failed",
	removing: "being removed",
};

/** `node1 is still booting`, `node1 has failed`, `node1 has no eth3` */
export function because({ name, reason }: { readonly name: string; readonly reason: string }): string {
	return `${name} ${reason === "failed" ? "has failed" : reason.startsWith("no ") ? `has ${reason}` : `is ${reason}`}`;
}

function findMachine(lab: LabState, text: string): Machine | undefined {
	return machineList(lab).find((m) => m.name === text);
}

/** What there is in place of what was named. */
function soUse(lab: LabState): string {
	return lab.rail.length === 0 ? "and the lab has none yet, so spawn one first" : `so use ${list(lab.rail, "or")}`;
}

export function noMachine(lab: LabState, text: string): string {
	return `No machine is called ${text}, ${soUse(lab)}.`;
}

export function noMatch(lab: LabState, glob: string): string {
	return `No machine matches ${glob}, ${soUse(lab)}.`;
}

function phaseNoun(phases: readonly Phase[]): string {
	if (phases.length > 3) return "a machine that is not being removed";
	return `${phases[0] === "off" ? "an" : "a"} ${list(phases, "or")} machine`;
}

function linkWord(m: Machine): string {
	switch (machineLink(m)) {
		case null:
			return m.life.phase;
		case "unplugged":
			return "no cable";
		case "up":
			return "up";
		case "cut":
			return "down";
	}
}

export function machineSuggestion(m: Machine): Suggestion {
	return { insert: m.name, label: m.name, detail: `${addressText(m)} · ${linkWord(m)}`, hue: m.hue };
}

export function allowed(m: Machine, ctx: ReadContext): boolean {
	return ctx.phases.includes(m.life.phase);
}

/** Nothing that was named is in a state that the verb takes. */
export function wrongState(ctx: ReadContext, skipped: Selection["skipped"]): Miss {
	const why =
		skipped.length === 0
			? `The lab has no machine for ${ctx.verb} yet, so spawn one first.`
			: `${ctx.verb} wants ${phaseNoun(ctx.phases)} here, and ${list(skipped.map(because), "and")}.`;
	return new Miss(why, undefined, false);
}

export function readMachine(text: string, ctx: ReadContext): Machine | Miss {
	const m = findMachine(ctx.lab, text);
	if (!m) return new Miss(noMachine(ctx.lab, text));
	return allowed(m, ctx) ? m : wrongState(ctx, [{ name: m.name, reason: PHASE_REASON[m.life.phase] }]);
}

export function noImage(lab: LabState, text: string): string {
	const names = lab.images.map((i) => i.name);
	const why = `No image is called ${text}`;
	return names.length === 0 ? `${why}, and the lab has none.` : `${why}, so use ${list(names, "or")}.`;
}

export function image(): Value<string> {
	return {
		kind: "positional",
		label: "image",
		noun: "an image such as alpine",
		about:
			"alpine, debian or lab: Alpine with iproute2, tcpdump, curl, dig, ssh, nginx, strace, sfdisk and mkfs installed, for use offline.",
		read(text, { lab }) {
			if (lab.images.some((i) => i.name === text)) return text;
			return new Miss(noImage(lab, text));
		},
		suggest(_typed, { lab }) {
			return lab.images.map((i) => ({ insert: i.name, label: i.name, detail: i.label }));
		},
		format: (name) => name,
		schema: { type: "string" },
	};
}

export function machine(): Live<MachineName, Machine> {
	return {
		kind: "positional",
		label: "machine",
		noun: "a machine such as node2",
		about: "A machine name, such as node2.",
		read(text, ctx) {
			const m = readMachine(text, ctx);
			return m instanceof Miss ? m : m.name;
		},
		resolve: readMachine,
		suggest(_typed, ctx) {
			return machineList(ctx.lab)
				.filter((m) => allowed(m, ctx))
				.map((m) => machineSuggestion(m));
		},
		format: (name) => name,
		schema: { type: "string" },
	};
}

/** `wants` is what asks for the name, and `such` one that would do. */
export function nameFault(text: string, fault: NameFault, wants: string, such: string): string {
	switch (fault.kind) {
		case "unreadable": {
			const lower = text.toLowerCase();
			const reads = !isNameFault(parseChosenName(lower));
			return reads
				? `${wants} wants lowercase letters, so use ${lower}.`
				: `${wants} wants lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen, such as ${such}, not ${text}.`;
		}
		case "too-long":
			return `${wants} wants at most ${MAX_NAME} characters, and that is ${fault.length}.`;
		case "lab":
			return `The lab gives out ${text} itself, so use another name, such as ${such}.`;
		case "word":
			return `${text} already means something in the lab, so use another name, such as ${text}-1.`;
	}
}

/** A name for a machine that is not there yet. Null is what no option says: `node<n>`. */
export function newName(): Value<MachineName | null> {
	return {
		kind: "positional",
		label: "name",
		noun: "a name such as web-1",
		about:
			"The machine's name and hostname: lowercase letters, digits and hyphens, such as web-1. Left out, node and a number. Needs count 1.",
		read(text) {
			const name = parseChosenName(text);
			return isNameFault(name) ? new Miss(nameFault(text, name, "--name", "web-1"), undefined, false) : name;
		},
		suggest: () => [],
		format: String,
		schema: { type: "string" },
	};
}

/** A machine or one of its sessions, with the machine as the lab has it when the line is planned. */
export interface Targeted {
	readonly target: MachineName | SessionId;
	readonly machine: Machine;
	/** Null for the machine's active session. */
	readonly session: SessionId | null;
}

/** A machine (its active session) or one session: `node2`, `node2:sh1`. */
export function target(): Live<MachineName | SessionId, Targeted> {
	return {
		kind: "positional",
		label: "machine or session",
		noun: "a machine or session such as node2 or node2:sh1",
		about: "A machine name (node2) for its active session, or one session (node2:sh1).",
		read(text, ctx) {
			const colon = text.indexOf(":");
			const m = readMachine(colon < 0 ? text : text.slice(0, colon), ctx);
			if (m instanceof Miss) return colon < 0 ? m : new Miss(m.message, { start: 0, end: colon }, m.fixable);
			if (colon < 0) return m.name;
			const session = m.sessions.find((s) => s === text);
			if (session) return session;
			const has = m.sessions.map((s) => s.slice(m.name.length + 1));
			return new Miss(`${m.name} has no session called ${text.slice(colon + 1)}, so use ${list(has, "or")}.`);
		},
		resolve(target, ctx) {
			const address = parseSessionId(target);
			const machine = readMachine(address?.machine ?? target, ctx);
			return machine instanceof Miss ? machine : { target, machine, session: address?.session ?? null };
		},
		suggest(_typed, ctx) {
			return machineList(ctx.lab)
				.filter((m) => allowed(m, ctx))
				.flatMap((m) => [
					machineSuggestion(m),
					...m.sessions.map((s) => ({
						insert: s,
						label: s,
						detail: s.endsWith(":console") ? "console" : "shell",
						hue: m.hue,
					})),
				]);
		},
		format: (t) => t,
		schema: { type: "string" },
	};
}

/** The machines one part of a comma list names: `node2`, `node*` or `all`. */
export function matchMachines(lab: LabState, part: string): readonly Machine[] | Miss {
	const all = machineList(lab);
	if (part === ALL_MACHINES) return all;
	if (part.includes("*")) {
		const matched = all.filter((m) => globMatch(part, m.name));
		return matched.length > 0 ? matched : new Miss(noMatch(lab, part));
	}
	const m = findMachine(lab, part);
	return m ? [m] : new Miss(noMachine(lab, part));
}

export const EVERY_MACHINE: Suggestion = {
	insert: ALL_MACHINES,
	label: ALL_MACHINES,
	detail: "every machine that can take it",
};

/**
 * `node2`, `node1,node3`, `node*` or `all`. Expands to the machines in the
 * verb's phases and records the rest as skipped, so `link down all` acts on
 * ready machines and says `skipped node4: still booting`.
 */
export function machines(): Live<Selection, Selected> {
	return {
		kind: "positional",
		label: "machines",
		noun: "machines such as node1,node3 or all",
		about: "One machine (node2), a comma list (node1,node3), a glob (node*) or all.",
		read(text, ctx) {
			const named = readList(text, (part) => (part === "" ? new Miss() : matchMachines(ctx.lab, part)));
			if (named instanceof Miss) return named;
			const picked: MachineName[] = [];
			const skipped: { name: MachineName; reason: string }[] = [];
			for (const m of named.flat()) {
				if (allowed(m, ctx)) {
					if (!picked.includes(m.name)) picked.push(m.name);
				} else if (!skipped.some((s) => s.name === m.name)) {
					skipped.push({ name: m.name, reason: PHASE_REASON[m.life.phase] });
				}
			}
			if (picked.length === 0) return wrongState(ctx, skipped);
			return { machines: picked, skipped, written: text };
		},
		resolve({ machines: names, skipped }, ctx) {
			const machines: Machine[] = [];
			for (const name of names) {
				const m = readMachine(name, ctx);
				if (m instanceof Miss) return m;
				machines.push(m);
			}
			return { machines, skipped };
		},
		suggest: (typed, ctx) =>
			suggestPart(
				typed,
				(listed) =>
					machineList(ctx.lab)
						.filter((m) => allowed(m, ctx) && !listed.includes(m.name))
						.map((m) => machineSuggestion(m)),
				EVERY_MACHINE,
			),
		format: (s) => s.written,
		schema: { type: "string" },
	};
}

/** The size of each extra disk. Null is what no option says: none. */
export function diskSizes(): Value<readonly GiB[] | null> {
	return {
		kind: "positional",
		label: "GiB,...",
		noun: "sizes in GiB such as 1,4",
		about: `Blank disks to add, as whole GiB each, such as 1,4: up to ${MAX_EXTRA_DISKS}, of 1 to ${MAX_EXTRA_GIB}. They are /dev/wdc and on, with no file system.`,
		read(text) {
			const read = readList(text, (part) => {
				const size = POSITIVE_INTEGER.test(part) ? parseGiB(Number(part)) : null;
				const why = `--extra-disk wants whole GiB from 1 to ${MAX_EXTRA_GIB}, such as 1,4, not ${part || "nothing"}.`;
				return size ?? new Miss(why, undefined, false);
			});
			if (read instanceof Miss || read.length <= MAX_EXTRA_DISKS) return read;
			const most = `A machine has up to ${MAX_EXTRA_DISKS} extra disks, and --extra-disk names ${read.length}.`;
			return new Miss(most, undefined, false);
		},
		suggest: (typed) =>
			suggestPart(typed, () => [1, 4, 16].map((size) => ({ insert: String(size), label: `${size} GiB` }))),
		format: (sizes) => (sizes ?? []).join(","),
		schema: { type: "string" },
	};
}
