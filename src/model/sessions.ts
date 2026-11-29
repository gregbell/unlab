// A machine's terminal sessions: the console it always has, and the shells opened on it while it is ready.

import { andList, sessionLabel } from "./identity.ts";
import { without } from "./record.ts";
import { patch, put, step } from "./step.ts";
import { ACCEPTS } from "./topology.ts";
import type { Effect, LabState, Machine, MachineName, Session, SessionId, Step } from "./types.ts";

/** The machine with its console alone, and nothing known of what it runs. The shells end with the guest. */
export function shellsClosed(
	state: LabState,
	machine: Machine,
): { state: LabState; machine: Machine; effects: Effect[] } {
	const [tab, ...shells] = machine.sessions;
	let sessions = state.sessions;
	for (const session of shells) sessions = without(sessions, session);
	const consoleSession = sessions[tab];
	if (consoleSession) sessions = { ...sessions, [tab]: patch(consoleSession, { shell: "unknown" }) };
	return {
		state: { ...state, sessions },
		machine: { ...machine, sessions: [tab], activeSession: tab },
		effects: shells.map((session) => ({ type: "screen/dispose", session })),
	};
}

/** `sh1 and sh2 closed with it.` */
export function closedWithIt(closed: readonly SessionId[]): string[] {
	return closed.length === 0 ? [] : [`${andList(closed.map(sessionLabel))} closed with it.`];
}

/** `sh<k>` on a ready machine. The number is per machine and never reused. */
export function openShell(state: LabState, name: MachineName): Step {
	const machine = state.machines[name];
	if (!machine || !ACCEPTS[machine.life.phase].commands) return step(state);
	const id: SessionId = `${name}:sh${machine.nextShell}`;
	const session: Session = { id, machine: name, kind: "shell", state: "opening", shell: "unknown" };
	const next = put(
		{ ...state, sessions: { ...state.sessions, [id]: session } },
		{ ...machine, sessions: [...machine.sessions, id], activeSession: id, nextShell: machine.nextShell + 1 },
	);
	// The screen first, so the pty's first bytes have somewhere to land.
	return step(next, [
		{ type: "screen/create", session: id },
		{ type: "pty/open", session: id },
	]);
}

function patchSession(state: LabState, id: SessionId, fields: Partial<Session>): Step {
	const session = state.sessions[id];
	if (!session) return step(state);
	const next = patch(session, fields);
	return next === session ? step(state) : step({ ...state, sessions: { ...state.sessions, [id]: next } });
}

export function sessionOpened(state: LabState, id: SessionId): Step {
	return patchSession(state, id, { state: "open" });
}

export function sessionShell(state: LabState, id: SessionId, shell: "prompt" | "running"): Step {
	return patchSession(state, id, { shell });
}

/** A shell's process exited. Its tab closes, and the tab to its left takes over if it was active. */
export function sessionEnded(state: LabState, id: SessionId): Step {
	const session = state.sessions[id];
	if (session?.kind !== "shell") return step(state);
	const sessions = without(state.sessions, id);
	const effects: Effect[] = [{ type: "screen/dispose", session: id }];
	const machine = state.machines[session.machine];
	if (!machine) return step({ ...state, sessions }, effects);
	const at = machine.sessions.indexOf(id);
	const [tab, ...shells] = machine.sessions;
	const closed: Machine = {
		...machine,
		sessions: [tab, ...shells.filter((other) => other !== id)],
		activeSession: machine.activeSession === id ? (machine.sessions[at - 1] ?? tab) : machine.activeSession,
	};
	return step(put({ ...state, sessions }, closed), effects);
}

export function selectTab(state: LabState, id: SessionId): Step {
	const session = state.sessions[id];
	const machine = session && state.machines[session.machine];
	if (!machine || machine.activeSession === id) return step(state);
	return step(put(state, { ...machine, activeSession: id }));
}
