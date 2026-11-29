import {
	type CommandDeps,
	createRegistry,
	type ExecOutcome,
	type ExecPort,
	type FilePort,
	isLineError,
	type LineError,
	type ParsedLine,
	parseLine,
	VERBS,
} from "../../src/commands/index.ts";
import { IMAGES, NO_EXEC, NO_FILES } from "../../src/commands/testing/lab.ts";
import {
	type CableCounters,
	type CommandEvent,
	createStore,
	type Effect,
	initialState,
	type LearnedMac,
	type MachineName,
	portName,
	type RuntimeEvent,
	type SessionId,
	type SwitchName,
	type SwitchTotals,
} from "../../src/model/index.ts";
import type { CapturedFrame } from "../../src/net/index.ts";

/**
 * The real store with every verb registered, for the tests of the commands,
 * the agent and the CLI link. The runtime is a recording stand-in that
 * answers `vm/stop` with `vm/stopped`, so removals finish, until it is held.
 */
export function storeLab(exec: ExecPort = NO_EXEC, files: FilePort = NO_FILES) {
	const effects: Effect[] = [];
	const events: CommandEvent[] = [];
	let clock = 0;
	let held = false;
	/** What each cable has carried, by a port that it is in: `counted.set("switch0:3", …)`. */
	const counted = new Map<string, CableCounters>();
	/** What each switch has learned, and its counters, by its name. */
	const learned = new Map<SwitchName, readonly LearnedMac[]>();
	const totals = new Map<SwitchName, SwitchTotals>();
	/** The frames the capture holds, oldest first, and the files a person was given to save. */
	const captured: CapturedFrame[] = [];
	const downloads: { readonly name: string; readonly type: string; readonly bytes: Uint8Array }[] = [];
	const store = createStore(initialState(IMAGES, { width: 1300, height: 500 }), (effect) => {
		effects.push(effect);
		if (effect.type === "vm/stop" && !held) {
			const { machine, attempt } = effect;
			store.dispatchRuntime({ type: "vm/stopped", machine, attempt, clean: true, at: clock });
		}
	});
	const deps: CommandDeps = {
		state: () => store.state,
		dispatch(event) {
			events.push(event);
			store.dispatchCommand(event);
		},
		until: store.until,
		now: () => clock,
		carried: (port) => counted.get(portName(port)),
		switches: {
			macTable: (of) => learned.get(of) ?? [],
			totals: (of) => totals.get(of) ?? { in: 0, delivered: 0, flooded: 0 },
			now: () => clock,
		},
		capture: { frames: () => captured, startedAt: 0 },
		download(name, type, bytes) {
			downloads.push({ name, type, bytes });
		},
		exec,
		files,
	};
	const registry = createRegistry(deps, VERBS);
	const signal = new AbortController().signal;

	const parsed = (line: string): ParsedLine => {
		const result = parseLine(registry, line, store.state);
		if (isLineError(result)) throw new Error(`expected ${line} to parse: ${result.message}`);
		return result;
	};

	const ready = (...names: readonly MachineName[]) => {
		for (const machine of names) store.dispatchRuntime({ type: "vm/ready", machine, attempt: 1, bootMs: 3582 });
	};

	return {
		deps,
		store,
		registry,
		effects,
		events,
		counted,
		learned,
		totals,
		captured,
		downloads,
		signal,
		/** From now on, a worker that is told to stop has not. */
		hold() {
			held = true;
		},
		advance(ms: number) {
			clock += ms;
		},
		runtime(...list: readonly RuntimeEvent[]) {
			for (const event of list) store.dispatchRuntime(event);
		},
		ready,
		parse: (line: string): ParsedLine | LineError => parseLine(registry, line, store.state),
		parsed,
		/** Runs a safe line from the bar, as typed. */
		async run(line: string, source: "bar" | "button" | "agent" = "bar") {
			const p = parsed(line);
			if (p.danger) throw new Error(`${line} needs an approval`);
			return p.run({ source, signal });
		},
		/** Spawns `count` alpine machines and brings them all to ready. */
		async lab(count: number) {
			const before = store.state.nextN;
			const p = parsed(`spawn ${count} alpine`);
			if (p.danger) throw new Error("spawn is safe");
			await p.run({ source: "bar", signal });
			const names = Array.from({ length: count }, (_, i): MachineName => `node${before + i}`);
			ready(...names);
			events.length = 0;
			effects.length = 0;
			return names;
		},
	};
}

export interface InjectCall {
	readonly session: SessionId;
	readonly line: string;
	readonly source: string;
	readonly resolve: (outcome: ExecOutcome) => void;
	readonly reject: (error: Error) => void;
}

/** An exec port whose calls the test settles by hand, so it can see they all started before any finished. */
export function manualExec() {
	const calls: InjectCall[] = [];
	const port: ExecPort = {
		inject(session, line, source, signal) {
			return new Promise((resolve, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
				calls.push({ session, line, source, resolve, reject });
			});
		},
	};
	return { port, calls };
}
