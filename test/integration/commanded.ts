// A lab that command-bar lines build, on real kernels in Node: the page's store, engine and every verb, through
// the parser that the bar and the agent tools use. A machine the engine boots is a kernel in a thread of its own,
// and a line run in it runs as root without a terminal, which Node does not have.

import { randomBytes } from "node:crypto";
import { type CaptureLog, createCaptureLog, type SwitchedFrame } from "../../src/capture/index.ts";
import { createRegistry, type ExecPort, isLineError, parseLine, type Result, VERBS } from "../../src/commands/index.ts";
import {
	type CableCounters,
	clockHz,
	createStore,
	initialState,
	type LabState,
	machineList,
	nicMac,
	type PortRef,
	parseSessionId,
	restoreWorkspace,
	type Store,
	type SwitchName,
	saveWorkspace,
} from "../../src/model/index.ts";
import type { NicNo } from "../../src/net/index.ts";
import { nodeClock } from "../../src/runtime/clock.ts";
import { createEngine } from "../../src/runtime/engine.ts";
import { Fabric, type TapEvent } from "../../src/runtime/fabric.ts";
import { seededStreams } from "../support/conditions.ts";
import { fakeScreens } from "../support/screens.ts";
import { imageBytes, nodeVms } from "./node-vms.ts";

/** A frame as a switch carried it, by the switch's name. */
export interface NamedTap extends TapEvent {
	readonly switch: SwitchName;
	/** ms since the lab was made. */
	readonly at: number;
}

/** What a line that ran answered. */
export type Ran = Exclude<Result, { kind: "failed" }>;

export interface CommandedLab {
	/** Runs a line as the bar runs it. One that cannot run, asks first or fails throws with what it said. */
	run(line: string): Promise<Ran>;
	/** Waits until every machine is ready. */
	ready(): Promise<void>;
	readonly state: LabState;
	/** Every frame that a switch accepted, in order. */
	readonly frames: readonly NamedTap[];
	/** What the cable in the port has carried and dropped. */
	carried(port: PortRef): CableCounters;
	/** The lab as the page saves it before a reload. */
	saved(): string;
	stop(): Promise<void>;
}

const IMAGES = [
	{ name: "alpine", label: "alpine" },
	{ name: "debian", label: "debian" },
	{ name: "lab", label: "lab" },
];
const READY_MS = 120_000;

/** A new lab, or the one that `saved` holds, as the page opens it after a reload. */
export async function commandLab(saved: string | null = null): Promise<CommandedLab> {
	const clock = nodeClock();
	const frames: NamedTap[] = [];
	const log = createCaptureLog({ now: () => clock.now(), schedule: (fn) => queueMicrotask(fn) });
	// The engine's own log, which also keeps each frame for the test. The switchboard hands it the whole of the fabric's tap.
	const capture: CaptureLog = Object.create(log, {
		appendFrame: {
			value(frame: SwitchedFrame) {
				frames.push({ ...(frame as SwitchedFrame & TapEvent), at: clock.now() });
				log.appendFrame(frame);
			},
		},
	});
	const vms = nodeVms();
	const restored = restoreWorkspace(initialState(IMAGES, { width: 1300, height: 500 }), saved);
	const store: Store = createStore(restored.state, (effect) => engine.run(effect));
	const engine = createEngine({
		store,
		clock,
		// What a cable loses and reorders is the same from run to run.
		newFabric: (events) => new Fabric(events, { random: seededStreams() }),
		capture,
		screens: fakeScreens().screens,
		startVm: vms.startVm,
		image: imageBytes,
		deleteDisks: () => {},
		startCopy: (job, on) => {
			on({ kind: "failed", reason: `${job.copy.machine}: a lab in Node keeps no checkpoints.` });
			return () => {};
		},
		announce: () => {},
		every(ms, fn) {
			const id = setInterval(fn, ms);
			return () => clearInterval(id);
		},
		promptToken: () => randomBytes(8).toString("hex"),
	});
	for (const effect of restored.effects) engine.run(effect);
	// As the page starts it: at rest the model still needs a clock, or its idea of now never moves.
	engine.run({ type: "clock", hz: clockHz(store.state) });

	const exec: ExecPort = {
		async inject(session, line) {
			const machine = parseSessionId(session)?.machine;
			if (!machine || store.state.machines[machine]?.life.phase !== "ready")
				throw new Error(`${session} is not at a prompt.`);
			const started = performance.now();
			const { exitCode, stdout, stderr } = await vms.exec(machine, line);
			const output = `${stdout}${stderr}`;
			const lines = output.split("\n").filter((one) => one.trim() !== "");
			return { exitCode, output, truncated: false, lastLine: lines.at(-1) ?? "", ms: performance.now() - started };
		},
	};
	const registry = createRegistry(
		{
			state: () => store.state,
			dispatch: (event) => store.dispatchCommand(event),
			until: store.until,
			now: () => clock.now(),
			carried: engine.reads.carried,
			switches: { ...engine.reads, now: () => clock.now() },
			capture: { frames: () => [], startedAt: 0 },
			download: () => {
				throw new Error("This lab saves no files.");
			},
			exec,
			files: { write: () => Promise.reject(new Error("This lab writes no files.")) },
		},
		VERBS,
	);
	const signal = new AbortController().signal;

	return {
		async run(line) {
			const parsed = parseLine(registry, line, store.state);
			if (isLineError(parsed)) throw new Error(`${line}: ${parsed.message}`);
			if (parsed.danger) throw new Error(`${line} asks first`);
			const result = await parsed.run({ source: "bar", signal });
			if (result.kind === "failed") throw new Error(`${line}: ${result.error.message}`);
			return result;
		},
		async ready() {
			const timeout = AbortSignal.timeout(READY_MS);
			await store.until((state) => machineList(state).every(({ life }) => life.phase === "ready"), timeout);
		},
		get state() {
			return store.state;
		},
		frames,
		carried: (port) => engine.reads.carried(port) ?? { delivered: 0, dropped: { loss: 0, rate: 0, mtu: 0 } },
		saved: () => saveWorkspace(store.state),
		async stop() {
			engine.dispose();
			clock.stop();
			await vms.stop();
		},
	};
}

/** The machine that has a MAC, by its name and NIC, as the capture names it. */
export function macNames(state: LabState): Map<string, string> {
	return new Map(
		machineList(state).flatMap(({ n, name, spec }) =>
			spec.nics.map((_, nic) => [nicMac(n, nic as NicNo), spec.nics.length > 1 ? `${name}:eth${nic}` : name] as const),
		),
	);
}
