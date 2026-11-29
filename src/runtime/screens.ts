// Terminal screens: one per session, for the session's whole life.
//
// A screen is where a session's bytes go. It scans them for the shell's OSC 133
// marks, and once an <unlab-terminal> has mounted it, it renders them with one
// WTerm (DOM renderer, input, selection, accessibility) over one GhosttyCore
// (Ghostty's VT engine in WebAssembly; the module is compiled once and every
// core instantiates it). Until then it keeps the bytes. Panes never move in
// the DOM, so a screen mounts once: a parked pane or a background tab is
// hidden, which pauses painting while parsing goes on.
//
// Line marks ("who typed a line") are kept in mark-store.ts, and the text is
// read back in terminal-text.ts. The stream itself is never touched.

import { WTerm } from "@wterm/dom";
import { GhosttyCore } from "@wterm/ghostty";
// Let the bundler emit the binary and hand us its real URL; left to resolve
// itself it can end up as a build-machine file: path.
import ghosttyWasmUrl from "@wterm/ghostty/ghostty-vt.wasm?url";
import type { SessionId } from "../model/index.ts";
import { type MarkSource, MarkStore, type VisibleMark } from "./mark-store.ts";
import { createPromptQueryFilter } from "./prompt-query.ts";
import { createShellTracker, type ShellEvent, type ShellPhase } from "./shell-tracker.ts";
import { lastLines, NOTHING, type Printed, printed, readText } from "./terminal-text.ts";
import { BODY_PADDING, ROW_HEIGHT_PX, TERMINAL_COLORS, TERMINAL_STYLE } from "./theme.ts";
import { DEFAULT_TTY_SIZE } from "./vm.ts";

/** A gutter rule over the rows of one injected command: its line and its output. */
export interface LineMark {
	readonly source: MarkSource;
	/**
	 * Close the mark at the cursor. The shell's next command-finished mark
	 * closes the oldest open mark by itself, at the exact end of the command's
	 * output, so this only matters for a command that never reports. Idempotent.
	 */
	end(): void;
	/**
	 * What the command printed: the marked rows as text, without the echoed
	 * command line. Empty once the rows have all left the scrollback, and for a
	 * mark begun before the screen was mounted.
	 */
	output(): Printed;
}

/** What a screen sends back: keys and terminal replies for the guest, and the grid's size. */
export interface ScreenIo {
	input(data: string): void;
	resize(cols: number, rows: number): void;
}

export interface Screen {
	readonly session: SessionId;
	/** What the session's shell is doing, from every byte written so far. */
	readonly shell: ShellPhase;
	/** A new boot. Believe only prompt marks with its token, starting over at unknown, on what the last guest left. */
	expectPromptToken(token: string): void;
	/** A line from the lab, after a guest that has ended. */
	note(text: string): void;
	/** The grid the guest should be drawing for. */
	readonly size: { readonly cols: number; readonly rows: number };
	/**
	 * Output from the guest, in order. Returns what it told us about the shell;
	 * usually nothing. An unmounted screen keeps the array, so do not reuse it.
	 */
	write(bytes: Uint8Array): readonly ShellEvent[];
	/** A line was sent to the session's shell. */
	submitted(): readonly ShellEvent[];
	/** The shell owes a typed-ahead line. See shell-tracker.ts. */
	readonly expectsTypedAhead: boolean;
	/** The session stayed quiet while it did, so the shell is at its prompt. */
	settle(): readonly ShellEvent[];
	/**
	 * Render into `host` from now on. Once per screen. Resolves when everything
	 * written so far is on the terminal. Mounting never takes keyboard focus.
	 */
	mount(host: HTMLElement): Promise<void>;
	/** Hidden screens keep parsing and stop painting. A shown screen fits its host and shows the latest output. */
	setVisible(visible: boolean): void;
	/** The focused screen has the keyboard and a solid cursor; the others show a hollow one. */
	setFocused(focused: boolean): void;
	/** Start a mark at the cursor, where `line` is about to be typed. */
	beginMark(source: MarkSource, line: string): LineMark;
	/** The marks on screen now. Marks whose rows have all left the scrollback are forgotten. */
	marks(): readonly VisibleMark[];
	/** Hear, at most once per animation frame, that `marks()` may have changed. */
	subscribe(listener: () => void): () => void;
	/** The last n lines of text, blank rows at the bottom left out. A soft-wrapped line is one line. */
	lastLines(n: number): string;
	/** Everything the terminal still holds, scrollback first. */
	readText(): string;
}

export interface Screens {
	/** The session's screen, created on first use. */
	create(session: SessionId, io: ScreenIo): Screen;
	get(session: SessionId): Screen | undefined;
	dispose(session: SessionId): void;
}

const SCROLLBACK_LINES = 5000;
/** Bytes kept for a screen nobody has mounted yet. A boot log is a few tens of kilobytes. */
const PENDING_LIMIT = 1 << 20;

const utf8 = new TextEncoder();

/**
 * Undoes what a guest can leave a terminal in: half an escape sequence, a
 * full-screen program's screen and scroll region, its keys, its mouse, a
 * hidden cursor, its colours, and text below the cursor. The rest of what the
 * terminal holds stays.
 *
 * Leaving the alternate screen restores the cursor the program came from, or
 * on the main screen the one saved just before, which changes nothing.
 */
const GUEST_ENDED = [
	"\x1b\\",
	"\x1b7\x1b[?1049l",
	"\x1b7\x1b[r\x1b8",
	"\x1b[J",
	"\x1b[?1;9;1000;1002;1003;1004;1005;1006;1015;2004;2026l",
	"\x1b[?7;25h",
	"\x1b[4l\x1b>\x1b[<99u",
	"\x1b(B\x0f\x1b[0m",
].join("");

const NO_EVENTS: readonly ShellEvent[] = Object.freeze([]);
const NO_MARKS: readonly VisibleMark[] = Object.freeze([]);

interface Buffering {
	readonly kind: "buffering";
	/** What was written, oldest first, from `head` on. Those before it were dropped to keep under the limit. */
	readonly pending: Uint8Array[];
	head: number;
	bytes: number;
	mounting: boolean;
}

interface Live {
	readonly kind: "live";
	readonly el: HTMLElement;
	readonly term: WTerm;
	readonly core: GhosttyCore;
	readonly follow: TailFollower;
}

/**
 * Keeps a terminal on its newest line when its box changes size. wterm checks
 * whether it was at the bottom only after the box has already shrunk, so a
 * pane that re-tiles smaller stops following its output. This remembers the
 * answer from before the layout changed and scrolls back to the bottom.
 */
interface TailFollower {
	disconnect(): void;
}

function followTail(el: HTMLElement, shown: () => boolean): TailFollower {
	let pinned = true;
	const track = () => {
		pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 5;
	};
	let disconnected = false;
	let frame: number | undefined;
	const observer = new ResizeObserver(() => {
		if (disconnected || !pinned || !shown()) return;
		if (frame !== undefined) cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			frame = undefined;
			if (!disconnected && shown()) el.scrollTop = el.scrollHeight;
		});
	});
	el.addEventListener("scroll", track, { passive: true });
	observer.observe(el);
	return {
		disconnect() {
			disconnected = true;
			if (frame !== undefined) {
				cancelAnimationFrame(frame);
				frame = undefined;
			}
			observer.disconnect();
			el.removeEventListener("scroll", track);
		},
	};
}

type State = Buffering | Live | { readonly kind: "disposed" };

interface OwnedScreen extends Screen {
	dispose(): void;
}

function createScreen(session: SessionId, io: ScreenIo, loadCore: () => Promise<GhosttyCore>): OwnedScreen {
	const tracker = createShellTracker();
	let withoutPromptQuery = createPromptQueryFilter();
	const listeners = new Set<() => void>();
	let state: State = { kind: "buffering", pending: [], head: 0, bytes: 0, mounting: false };
	let size: { cols: number; rows: number } = DEFAULT_TTY_SIZE;
	let visible = true;
	let focused = false;
	let replaying = false;
	let notifyFrame: number | undefined;
	let revealFrame: number | undefined;
	let touched = false;

	const invalidate = () => {
		if (notifyFrame !== undefined || listeners.size === 0 || state.kind === "disposed") return;
		notifyFrame = requestAnimationFrame(() => {
			notifyFrame = undefined;
			if (state.kind === "disposed") return;
			for (const listener of [...listeners]) listener();
		});
	};
	const resized = (cols: number, rows: number) => {
		if (cols === size.cols && rows === size.rows) return;
		size = { cols, rows };
		io.resize(cols, rows);
		invalidate();
	};
	const marks = new MarkStore(invalidate);

	const reveal = (live: Live) => {
		live.term.fit();
		live.term.setRenderingPaused(false);
		// A hidden element loses its scroll offset, and wterm follows output only
		// from the bottom. Its own render is already queued for this frame.
		if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
		revealFrame = requestAnimationFrame(() => {
			revealFrame = undefined;
			if (state === live && visible) live.el.scrollTop = live.el.scrollHeight;
		});
	};

	const keep = (buffer: Buffering, bytes: Uint8Array) => {
		const { pending } = buffer;
		pending.push(bytes);
		buffer.bytes += bytes.length;
		while (buffer.bytes > PENDING_LIMIT && pending.length - buffer.head > 1)
			buffer.bytes -= pending[buffer.head++].length;
		// Cut what was dropped once it is half the array, so the array never holds twice what is kept.
		if (buffer.head > pending.length / 2) {
			pending.splice(0, buffer.head);
			buffer.head = 0;
		}
	};

	const unanchored = (source: MarkSource): LineMark => ({ source, end() {}, output: () => NOTHING });

	const show = (bytes: Uint8Array) => {
		if (state.kind === "buffering") keep(state, bytes);
		else if (state.kind === "live") state.term.write(bytes);
		invalidate();
	};

	return {
		session,
		get shell() {
			return tracker.phase;
		},
		expectPromptToken(token) {
			tracker.expectToken(token);
			withoutPromptQuery = createPromptQueryFilter();
			if (touched) show(utf8.encode(GUEST_ENDED));
		},
		note(text) {
			show(utf8.encode(`${GUEST_ENDED}\r\n\x1b[2m${text}\x1b[0m\r\n`));
		},
		get size() {
			return size;
		},

		write(raw) {
			if (state.kind === "disposed") return NO_EVENTS;
			touched = true;
			const bytes = withoutPromptQuery(raw);
			const events = tracker.scan(bytes);
			if (state.kind === "buffering") {
				keep(state, bytes);
				return events;
			}
			const { term, core } = state;
			let written = 0;
			for (const event of events) {
				if (event.kind !== "finished") continue;
				const open = marks.open();
				if (!open) break;
				// Stop at the mark, so the open line mark ends where the command's
				// output did and not after the prompt that follows in the same chunk.
				term.write(bytes.subarray(written, event.at));
				written = event.at;
				marks.close(open, core);
			}
			if (written < bytes.length) term.write(written === 0 ? bytes : bytes.subarray(written));
			invalidate();
			return events;
		},

		submitted: () => tracker.submitted(),
		get expectsTypedAhead() {
			return tracker.expectsTypedAhead;
		},
		settle: () => tracker.settle(),

		async mount(host) {
			if (state.kind === "disposed") return;
			if (state.kind !== "buffering" || state.mounting) throw new Error(`${session} is already mounted`);
			const buffer = state;
			buffer.mounting = true;

			const el = host.ownerDocument.createElement("div");
			el.setAttribute("aria-label", `Terminal ${session}`);
			for (const [property, value] of Object.entries(TERMINAL_STYLE)) el.style.setProperty(property, value);
			host.append(el);

			let core: GhosttyCore | undefined;
			let term: WTerm | undefined;
			try {
				core = await loadCore();
				term = new WTerm(el, {
					core,
					cols: size.cols,
					rows: size.rows,
					autoResize: true,
					cursorBlink: false,
					renderingPaused: !visible,
					announceOutput: true,
					webmcp: false,
					onData: (data) => {
						// Replies to queries in replayed output answer questions the guest stopped asking.
						if (!replaying) io.input(data);
					},
					onResize: resized,
				});
				term.setThemeColors(TERMINAL_COLORS);
				// init() focuses the terminal's input. A new terminal must not take the keyboard.
				el.inert = true;
				try {
					await term.init();
				} finally {
					el.inert = false;
				}
			} catch (e) {
				term?.destroy();
				core?.dispose();
				el.remove();
				buffer.mounting = false;
				throw e;
			}
			if (state !== buffer) {
				term.destroy();
				core.dispose();
				el.remove();
				return;
			}

			replaying = true;
			try {
				for (let i = buffer.head; i < buffer.pending.length; i++) term.write(buffer.pending[i]);
			} finally {
				replaying = false;
			}
			const live: Live = { kind: "live", el, term, core, follow: followTail(el, () => state === live && visible) };
			state = live;
			el.addEventListener("scroll", invalidate, { passive: true });
			resized(term.cols, term.rows);
			if (visible) reveal(live);
			if (focused) term.focus();
			invalidate();
		},

		setVisible(next) {
			if (visible === next) return;
			visible = next;
			if (state.kind !== "live") return;
			if (next) reveal(state);
			else state.term.setRenderingPaused(true);
			invalidate();
		},

		setFocused(next) {
			focused = next;
			if (state.kind !== "live") return;
			if (next) {
				state.term.focus();
				return;
			}
			const active = state.el.ownerDocument.activeElement;
			if (active instanceof HTMLElement && state.el.contains(active)) active.blur();
		},

		beginMark(source, line) {
			if (state.kind !== "live") return unanchored(source);
			const mark = marks.begin(state.core, source);
			if (!mark) return unanchored(source);
			return {
				source,
				end() {
					if (state.kind === "live" && marks.has(mark)) marks.close(mark, state.core);
				},
				output() {
					if (state.kind !== "live" || !marks.has(mark)) return NOTHING;
					const span = marks.span(mark, state.core);
					return span ? printed(state.core, span, line) : NOTHING;
				},
			};
		},

		marks() {
			if (state.kind !== "live" || !visible) return NO_MARKS;
			const { core, el } = state;
			const rowHeight = Number.parseFloat(el.style.getPropertyValue("--term-row-height")) || ROW_HEIGHT_PX;
			return marks.visible(core, {
				scrolled: el.scrollTop / rowHeight,
				top: -BODY_PADDING.top / rowHeight,
				bottom: (el.clientHeight - BODY_PADDING.top) / rowHeight,
			});
		},

		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},

		lastLines: (n) => (state.kind === "live" ? lastLines(state.core, n) : ""),
		readText: () => (state.kind === "live" ? readText(state.core) : ""),

		dispose() {
			const was = state;
			state = { kind: "disposed" };
			if (notifyFrame !== undefined) {
				cancelAnimationFrame(notifyFrame);
				notifyFrame = undefined;
			}
			if (revealFrame !== undefined) {
				cancelAnimationFrame(revealFrame);
				revealFrame = undefined;
			}
			marks.clear();
			listeners.clear();
			if (was.kind !== "live") return;
			was.el.removeEventListener("scroll", invalidate);
			was.follow.disconnect();
			was.term.destroy();
			was.core.dispose();
			was.el.remove();
		},
	};
}

export function createScreens(): Screens {
	const screens = new Map<SessionId, OwnedScreen>();
	const loadCore = () => GhosttyCore.load({ wasmPath: ghosttyWasmUrl, scrollbackLines: SCROLLBACK_LINES });
	return {
		create(session, io) {
			const existing = screens.get(session);
			if (existing) return existing;
			const screen = createScreen(session, io, loadCore);
			screens.set(session, screen);
			return screen;
		},
		get: (session) => screens.get(session),
		dispose(session) {
			screens.get(session)?.dispose();
			screens.delete(session);
		},
	};
}
