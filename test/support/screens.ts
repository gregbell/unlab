// Screens without a terminal: each scans what it is written for the shell's marks, as a real one does, and keeps it.

import type { SessionId } from "../../src/model/index.ts";
import type { MarkSource } from "../../src/runtime/mark-store.ts";
import type { LineMark, Screen, ScreenIo, Screens } from "../../src/runtime/screens.ts";
import { createShellTracker } from "../../src/runtime/shell-tracker.ts";

export interface FakeMark extends LineMark {
	readonly line: string;
	ended: number;
}

export interface FakeScreen extends Screen {
	readonly io: ScreenIo;
	readonly written: Uint8Array[];
	readonly made: FakeMark[];
	readonly notes: string[];
	text(): string;
	/** What the next mark's rows will read as. */
	printed: string;
	/** Whether the next mark's start has left the scrollback. */
	cut: boolean;
	resizeTo(cols: number, rows: number): void;
}

export function fakeScreens() {
	const live = new Map<SessionId, FakeScreen>();
	const disposed: SessionId[] = [];
	const screens: Screens = {
		create(session, io) {
			const tracker = createShellTracker();
			const written: Uint8Array[] = [];
			const made: FakeMark[] = [];
			const notes: string[] = [];
			let size = { cols: 100, rows: 30 };
			const screen: FakeScreen = {
				session,
				io,
				written,
				made,
				notes,
				printed: "",
				cut: false,
				text: () => written.map((b) => new TextDecoder().decode(b)).join(""),
				get shell() {
					return tracker.phase;
				},
				expectPromptToken(token) {
					tracker.expectToken(token);
				},
				get size() {
					return size;
				},
				resizeTo(cols, rows) {
					size = { cols, rows };
					io.resize(cols, rows);
				},
				note(text) {
					notes.push(text);
				},
				write(b) {
					written.push(b);
					return tracker.scan(b);
				},
				submitted: () => tracker.submitted(),
				get expectsTypedAhead() {
					return tracker.expectsTypedAhead;
				},
				settle: () => tracker.settle(),
				mount: async () => {},
				setVisible() {},
				setFocused() {},
				beginMark(source: MarkSource, line: string) {
					const mark: FakeMark = {
						source,
						line,
						ended: 0,
						end() {
							mark.ended++;
						},
						output: () => ({ text: screen.printed, truncated: screen.cut }),
					};
					made.push(mark);
					return mark;
				},
				marks: () => [],
				subscribe: () => () => {},
				lastLines: () => "",
				readText: () => "",
			};
			live.set(session, screen);
			return screen;
		},
		get: (session) => live.get(session),
		dispose(session) {
			live.delete(session);
			disposed.push(session);
		},
	};
	const get = (session: SessionId): FakeScreen => {
		const s = live.get(session);
		if (!s) throw new Error(`no screen for ${session}`);
		return s;
	};
	return { screens, get, disposed };
}
