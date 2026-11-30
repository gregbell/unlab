import { html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import {
	addressText,
	type LabState,
	type MachineName,
	parseSessionId,
	type SessionId,
	type SwitchName,
	selectFocused,
} from "../../model/index.ts";
import { closeIcon, maximiseIcon, parkIcon, restoreIcon } from "../base/icons.ts";
import type { AppServices } from "../services.ts";
import type { SpawnChoice } from "../spawn-form/form.ts";
import { type Icon, icon } from "./icons.ts";
import {
	alignWithLab,
	type Box,
	firstDesktop,
	type Item,
	item,
	type Layout,
	loadLayout,
	type Point,
	resized,
	startupBoxes,
} from "./layout.ts";

function storageUnavailable(error: unknown): boolean {
	return error instanceof DOMException && (error.name === "QuotaExceededError" || error.name === "SecurityError");
}

const LAYOUT = "unlab.desktop.layout.v1";
const utilityTitles = {
	welcome: "Welcome to unLAB",
	inspector: "Packet inspector",
	spawn: "Add machines",
	agent: "WebMCP",
	switch: "Add switch",
	patch: "Patch cable",
	about: "About unLAB",
	ssh: "SSH access",
	manual: "Manual",
	exercise: "Exercise",
} as const;
export type UtilityKind = keyof typeof utilityTitles;
const utilitySize: Record<UtilityKind, [number, number]> = {
	welcome: [788, 432],
	inspector: [850, 480],
	spawn: [648, 470],
	agent: [420, 510],
	switch: [420, 245],
	patch: [420, 245],
	about: [465, 350],
	ssh: [465, 440],
	manual: [1130, 780],
	exercise: [1130, 780],
};
/** A window the desktop opens for the session and does not keep across a reload. */
type Utility = Box & {
	title?: string;
	kind: UtilityKind;
	id: string;
	z: number;
	state: Item["state"];
	resumeMax?: boolean;
	side?: Item["side"];
};
export type Win = Item | Utility;

export const utilityTitle = (kind: UtilityKind) => utilityTitles[kind];
export const visible = (w: Win) => w.state === "open" || w.state === "max";
export const terminalLabel = (session: string, compact = false) => {
	const ref = parseSessionId(session);
	if (!ref) return "Terminal";
	if (compact) return ref.shell ? `${ref.machine} · ${ref.label}` : ref.machine;
	return `${ref.machine} · terminal${ref.shell ? ` ${ref.shell}` : ""}`;
};
export const label = (w: Win) =>
	w.kind === "switch-details"
		? `${w.name} · Switch details`
		: w.kind === "config"
			? `${w.name} · Configuration`
			: w.kind === "topology"
				? "Topology"
				: w.kind === "rack"
					? "Rack manager"
					: w.kind === "console"
						? terminalLabel(w.session)
						: w.kind === "capture"
							? `Capture · ${w.on}`
							: w.kind === "note"
								? "Note"
								: ((w.kind === "exercise" ? w.title : undefined) ?? utilityTitles[w.kind]);
export const mark = (w: Win): Icon =>
	w.kind === "exercise"
		? "manual"
		: w.kind === "welcome"
			? "rack"
			: w.kind === "inspector"
				? "capture"
				: w.kind === "switch-details"
					? "switch"
					: w.kind === "topology"
						? "network"
						: w.kind === "config" || w.kind === "spawn"
							? "machine"
							: w.kind;
export const cap = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));
const rect = (b: Box) => `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
const edges = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
const PUSH = 24;

export interface WindowsHost extends ReactiveControllerHost, HTMLElement {
	readonly app: AppServices;
}

/**
 * The desktop's windows: which are open, in what order, where, and at what
 * size. It moves and resizes them under the pointer, snaps them to the
 * screen's edges, flies them to and from the dock, and keeps the layout of
 * the lab's own windows across reloads.
 */
export class WindowManager implements ReactiveController {
	readonly #host: WindowsHost;
	/** Gives the lab's keyboard to the session, as a press in its terminal does. */
	readonly #focus: (session: SessionId) => void;
	readonly #layout: Layout;
	#hasOwnLayout: boolean;
	readonly #restoring = new WeakSet<Win>();
	#utilities: Utility[] = [];
	#unsaved = false;
	/** The window that has focus. */
	active = "";
	/** The terminal window that takes typing. */
	typing: string | null = null;
	/** What Welcome handed the machine wizard, kept while Add machines is open. */
	spawnChoice?: SpawnChoice;
	readonly #flights = new Map<string, { animation?: Animation }>();
	readonly #observer: ResizeObserver;
	#clean = new AbortController();
	#drag: { w: Win; before: Box; start: Point; dir: string; pointerId: number; insideY: number } | null = null;
	#snap: "left" | "right" | "full" | null = null;

	constructor(host: WindowsHost, focus: (session: SessionId) => void) {
		const loaded = loadLayout(LAYOUT, firstDesktop);
		this.#layout = loaded.layout;
		this.#hasOwnLayout = loaded.source === "saved";
		this.#host = host;
		this.#focus = focus;
		this.#observer = new ResizeObserver(() => host.requestUpdate());
		host.addController(this);
	}

	hostConnected(): void {
		if (this.#clean.signal.aborted) this.#clean = new AbortController();
		alignWithLab(this.#layout, this.#lab);
		this.#layout.items = this.#layout.items.filter((w) => {
			const ref = w.kind === "console" ? parseSessionId(w.session) : null;
			if (!ref?.shell || this.#lab.sessions[ref.session]) return true;
			if (w.state === "closed") return false;
			this.#restoring.add(w);
			return true;
		});
		if (!this.#layout.items.some((w) => w.kind === "topology")) {
			this.#layout.items.push(item({ kind: "topology" }, startupBoxes().topology, 1));
		}
		this.active = this.#front?.id ?? "";
		const opts = { signal: this.#clean.signal };
		window.addEventListener("pointermove", this.#move, opts);
		window.addEventListener("pointerup", this.#up, opts);
		window.addEventListener("pointercancel", this.#cancel, opts);
		window.addEventListener("resize", () => this.#host.requestUpdate(), opts);
		window.addEventListener("pagehide", () => this.save(), opts);
		if (this.#unsaved) window.addEventListener("beforeunload", this.#beforeUnload, opts);
	}

	hostDisconnected(): void {
		this.#observer.disconnect();
		this.#clean.abort();
		this.#drag = null;
		this.#snap = null;
		this.#host.requestUpdate();
		for (const flight of this.#flights.values()) flight.animation?.cancel();
		this.#flights.clear();
	}

	/** Follows the work area's size, so maximized and snapped windows fill it. */
	observe(work: Element): void {
		this.#observer.observe(work);
	}

	get #lab(): LabState {
		return this.#host.app.store.state;
	}

	get windows(): Win[] {
		return [...this.#layout.items, ...this.#utilities];
	}

	/** The lab's own windows, which a reload keeps. */
	get items(): readonly Item[] {
		return this.#layout.items;
	}

	restoring(w: Win): boolean {
		return this.#restoring.has(w);
	}

	bindSession(w: Extract<Item, { kind: "console" }>, session: SessionId): void {
		w.session = session;
		this.#restoring.delete(w);
		this.changed();
	}

	reconcileShells(sessions: LabState["sessions"]): void {
		const ids = new Set<string>();
		this.#layout.items = this.#layout.items.filter((w) => {
			if (w.kind !== "console" || this.restoring(w)) return true;
			const ref = parseSessionId(w.session);
			if (!ref?.shell || sessions[ref.session]) return true;
			ids.add(w.id);
			this.#cancelFlight(w);
			return false;
		});
		if (!ids.size) return;
		if (this.#drag && ids.has(this.#drag.w.id)) {
			this.#drag = null;
			this.#snap = null;
		}
		if (ids.has(this.active)) this.active = this.#front?.id ?? "";
		if (this.typing && ids.has(this.typing)) this.typing = null;
		this.changed();
	}

	get #front() {
		return this.windows.filter(visible).sort((a, b) => b.z - a.z)[0];
	}

	get area() {
		const el = this.#host.querySelector(".dt-work");
		return { w: el?.clientWidth ?? innerWidth, h: el?.clientHeight ?? innerHeight - 110 };
	}

	/** Whether this desktop has adopted a layout, even if its latest save failed. */
	get hasOwnLayout(): boolean {
		return this.#hasOwnLayout;
	}

	/** Some window is flying to or from the dock. */
	get animating(): boolean {
		return this.#flights.size > 0;
	}

	flies(w: Win): boolean {
		return this.#flights.has(w.id);
	}

	/** Drops the windows of machines and switches that are gone, and moves focus off one that went. */
	align(lab: LabState): void {
		alignWithLab(this.#layout, lab);
		if (!this.windows.some((w) => w.id === this.active && visible(w))) {
			this.active = this.#front?.id ?? "";
			this.typing = null;
		}
		this.save();
	}

	/** The front window takes focus, and no terminal takes typing. */
	unfocus(): void {
		this.active = this.#front?.id ?? "";
		this.typing = null;
	}

	/** Sends the window to the dock without flying it there, and the front window takes focus. */
	park(w: Win): void {
		w.state = "mini";
		this.active = this.#front?.id ?? "";
		this.changed();
	}

	get unsaved(): boolean {
		return this.#unsaved;
	}

	readonly #beforeUnload = (event: BeforeUnloadEvent): void => {
		if (!this.#unsaved) return;
		event.preventDefault();
		event.returnValue = "";
	};

	save(): void {
		const snapshot = JSON.stringify(this.#layout);
		this.#hasOwnLayout = true;
		let unsaved = false;
		try {
			localStorage.setItem(LAYOUT, snapshot);
		} catch (error) {
			if (!storageUnavailable(error)) throw error;
			unsaved = true;
		}
		if (unsaved !== this.#unsaved) {
			this.#unsaved = unsaved;
			if (unsaved) window.addEventListener("beforeunload", this.#beforeUnload, { signal: this.#clean.signal });
			else window.removeEventListener("beforeunload", this.#beforeUnload);
			this.#host.requestUpdate();
		}
	}

	changed(): void {
		this.save();
		this.#host.requestUpdate();
	}

	#fit(b: Box): Box {
		const a = this.area,
			w = cap(b.w, Math.min(260, a.w), a.w),
			h = cap(b.h, Math.min(128, a.h), a.h);
		return { w, h, x: cap(b.x, 0, a.w - w), y: cap(b.y, 0, a.h - h) };
	}

	#box(w: Win) {
		if (w.state === "max" || (w.resumeMax && this.#flights.has(w.id))) return { x: 0, y: 0, ...this.area };
		if (w.side) {
			const a = this.area;
			return { x: w.side === "left" ? 0 : a.w / 2, y: 0, w: a.w / 2, h: a.h };
		}
		return this.#fit(w);
	}

	raise(w: Win, terminal = false): void {
		const from = w.state === "mini" ? this.#dockButton(w)?.getBoundingClientRect() : undefined;
		if (!visible(w)) w.state = w.resumeMax ? "max" : "open";
		w.resumeMax = false;
		if (this.#front?.id !== w.id) w.z = 1 + Math.max(0, ...this.windows.map((i) => i.z));
		this.active = w.id;
		this.typing = terminal && w.kind === "console" ? w.id : null;
		const ref = terminal && w.kind === "console" && !this.restoring(w) ? parseSessionId(w.session) : null;
		const lab = this.#lab;
		if (
			ref &&
			lab.machines[ref.machine]?.life.phase === "ready" &&
			(selectFocused(lab) !== ref.machine || lab.machines[ref.machine]?.activeSession !== ref.session)
		)
			this.#focus(ref.session);
		this.changed();
		if (from) void this.#animateDock(w, from, true);
	}

	#dockButton(w: Win) {
		return this.#host.querySelector<HTMLButtonElement>(`[data-restore="${CSS.escape(w.id)}"]`);
	}

	#cancelFlight(w: Win) {
		this.#flights.get(w.id)?.animation?.cancel();
		this.#flights.delete(w.id);
	}

	async #animateDock(w: Win, origin: DOMRect, restoring: boolean) {
		this.#cancelFlight(w);
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		const ticket: { animation?: Animation } = {};
		this.#flights.set(w.id, ticket);
		this.#host.requestUpdate();
		try {
			await this.#host.updateComplete;
			if (this.#flights.get(w.id) !== ticket) return;
			const el = this.windowEl(w);
			if (!el) return;
			const base = el.getBoundingClientRect(),
				button = this.#dockButton(w);
			if (button && !restoring) button.scrollIntoView({ block: "nearest", inline: "nearest" });
			const end = restoring ? base : button?.getBoundingClientRect();
			if (!end || !base.width || !base.height) return;
			const frame = (r: DOMRect, opacity: number) => ({
				transformOrigin: "top left",
				transform: `translate(${r.left - base.left}px,${r.top - base.top}px) scale(${r.width / base.width},${r.height / base.height})`,
				opacity,
			});
			ticket.animation = el.animate([frame(origin, restoring ? 0.2 : 1), frame(end, restoring ? 1 : 0.2)], {
				duration: restoring ? 205 : 245,
				easing: restoring ? "cubic-bezier(.16,1,.32,1)" : "cubic-bezier(.42,0,.75,.5)",
				fill: "both",
			});
			await ticket.animation.finished;
		} catch (error) {
			if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
		} finally {
			if (this.#flights.get(w.id) === ticket) {
				ticket.animation?.cancel();
				this.#flights.delete(w.id);
				this.#host.requestUpdate();
			}
		}
	}

	minimise(w: Win): void {
		const from = this.windowEl(w)?.getBoundingClientRect();
		w.resumeMax = w.state === "max";
		w.state = "mini";
		this.unfocus();
		this.changed();
		if (from) void this.#animateDock(w, from, false);
	}

	maximise(w: Win): void {
		const was = w.state;
		this.raise(w, this.typing === w.id);
		w.state = was === "max" ? "open" : "max";
		this.changed();
	}

	close(w: Win): void {
		this.#cancelFlight(w);
		const { store } = this.#host.app;
		if (w.kind === "welcome") this.dismiss("welcome");
		else if (w.kind === "spawn") store.dispatchUi({ type: "ui/view", view: "lab" });
		else if (w.kind === "agent") store.dispatchUi({ type: "ui/agent-panel", open: false });
		else if (
			w.kind === "inspector" ||
			w.kind === "switch" ||
			w.kind === "patch" ||
			w.kind === "about" ||
			w.kind === "ssh" ||
			w.kind === "manual" ||
			w.kind === "exercise"
		)
			this.dismiss(w.kind);
		else if ((w.kind === "console" && !this.restoring(w)) || w.kind === "rack" || w.kind === "topology") {
			w.state = "closed";
			w.resumeMax = false;
		} else this.#layout.items = this.#layout.items.filter((i) => i.id !== w.id);
		this.unfocus();
		this.changed();
	}

	#nextBox(width: number, height: number) {
		const a = this.area,
			offset = 18 * (this.windows.filter(visible).length % 5);
		return this.#fit({ x: (a.w - width) / 2 + offset, y: (a.h - height) / 2 + offset, w: width, h: height });
	}

	/** Opens the utility window, or brings it to the front. */
	open(kind: UtilityKind, title?: string): void {
		let w = this.#utilities.find((w) => w.kind === kind);
		if (!w) {
			w = {
				...this.#nextBox(...utilitySize[kind]),
				kind,
				id: kind,
				z: 0,
				state: "open",
			};
			if (kind === "welcome" || kind === "manual" || kind === "exercise") {
				const area = this.area;
				w.x = (area.w - w.w) / 2;
				w.y = (area.h - w.h) / 2;
			}
			this.#utilities.push(w);
		}
		if (title) w.title = title;
		this.raise(w);
	}

	dismiss(kind: UtilityKind): void {
		if (kind === "spawn") this.spawnChoice = undefined;
		this.#utilities = this.#utilities.filter((w) => w.kind !== kind);
		if (this.active === kind) this.active = this.#front?.id ?? "";
		this.#host.requestUpdate();
	}

	showRack(kind: "rack" | "topology" = "rack"): void {
		const w = this.#layout.items.find((i) => i.kind === kind);
		if (w) this.raise(w);
	}

	showSession(session: SessionId, keyboard = true, box?: Box): Win {
		let w = this.#layout.items.find((w) => w.kind === "console" && !this.restoring(w) && w.session === session);
		if (!w) {
			w = item({ kind: "console", session }, box ?? this.#nextBox(600, 328), 0);
			this.#layout.items.push(w);
		}
		this.raise(w, keyboard);
		return w;
	}

	capture(on: string): void {
		let w = this.#layout.items.find((w) => w.kind === "capture" && w.on === on);
		if (!w) {
			w = item({ kind: "capture", on }, this.#nextBox(558, 246), 0);
			this.#layout.items.push(w);
		}
		this.raise(w);
	}

	note(): void {
		const w = item({ kind: "note", text: "" }, this.#nextBox(370, 230), 0);
		this.#layout.items.push(w);
		this.raise(w);
		void this.#host.updateComplete.then(() => this.windowEl(w)?.querySelector("textarea")?.focus());
	}

	/** Opens the machine's Configuration window, or brings it to the front. */
	configure(name: MachineName, machineNumber: number): void {
		let w = this.#layout.items.find((w) => w.kind === "config" && w.machineNumber === machineNumber);
		if (!w) {
			w = item({ kind: "config", name, machineNumber }, this.#nextBox(490, 455), 0);
			this.#layout.items.push(w);
		}
		this.raise(w);
	}

	/** Opens the switch's Switch details window, or brings it to the front. */
	details(name: SwitchName): void {
		let w = this.#layout.items.find((w) => w.kind === "switch-details" && w.name === name);
		if (!w) {
			w = item({ kind: "switch-details", name }, this.#nextBox(490, 465), 0);
			this.#layout.items.push(w);
		}
		this.raise(w);
	}

	windowEl(w: Win) {
		return this.#host.querySelector<HTMLElement>(`[data-window="${CSS.escape(w.id)}"]`);
	}

	#grab(e: PointerEvent, w: Win) {
		const el = e.target;
		if (this.#drag || e.button !== 0 || !(el instanceof Element)) return;
		const term = !!el.closest("unlab-terminal");
		this.raise(w, term);
		if (term) return;
		if (el.closest("button,input,select,textarea")) return;
		const dir = el.closest("[data-edge]")?.getAttribute("data-edge") ?? "";
		if (!dir && !el.closest(".dt-title")) return;
		e.preventDefault();
		this.windowEl(w)?.focus({ preventScroll: true });
		this.#snap = null;
		this.#drag = {
			w,
			before: this.#box(w),
			start: { x: e.clientX, y: e.clientY },
			dir,
			pointerId: e.pointerId,
			insideY: e.clientY,
		};
	}

	readonly #move = (e: PointerEvent) => {
		const d = this.#drag;
		if (!d || d.pointerId !== e.pointerId) return;
		let dx = e.clientX - d.start.x,
			dy = e.clientY - d.start.y;
		if (d.w.state === "max" || (d.w.side && !d.dir)) {
			if (Math.abs(dx) + Math.abs(dy) < 5) return;
			const from = d.before;
			d.w.state = "open";
			delete d.w.side;
			d.before = this.#fit({ ...d.w, x: e.clientX - ((d.start.x - from.x) / from.w) * d.w.w, y: 0 });
			d.start = { x: e.clientX, y: e.clientY };
			dx = dy = 0;
		}
		if (dx || dy) delete d.w.side;
		if (d.dir) Object.assign(d.w, this.#fit(resized(d.before, d.dir, dx, dy)));
		else {
			const x = d.before.x + dx,
				moved = this.#fit({ ...d.before, x, y: d.before.y + dy }),
				side = x < 0 ? "left" : x + moved.w > this.area.w ? "right" : null,
				over = side === "left" ? -x : x + moved.w - this.area.w;
			if (!side) d.insideY = e.clientY;
			Object.assign(d.w, moved);
			// A push counts from where the window met the side, so a window pinned on both sides needs a mostly sideways drag.
			this.#snap =
				e.clientY <= 46
					? "full"
					: e.clientX < 10
						? "left"
						: e.clientX > innerWidth - 10
							? "right"
							: over >= PUSH && (this.#snap === side || over >= Math.abs(e.clientY - d.insideY))
								? side
								: null;
		}
		this.#host.requestUpdate();
	};

	readonly #cancel = (e: PointerEvent) => {
		if (this.#drag?.pointerId !== e.pointerId) return;
		this.#drag = null;
		this.#snap = null;
		this.#host.requestUpdate();
	};

	readonly #up = (e: PointerEvent) => {
		if (this.#drag?.pointerId !== e.pointerId) return;
		if (this.#snap === "full") this.#drag.w.state = "max";
		else if (this.#snap) this.#drag.w.side = this.#snap;
		this.#snap = null;
		this.#drag = null;
		this.changed();
	};

	#hue(w: Win) {
		const ref = w.kind === "console" ? parseSessionId(w.session) : null;
		return ref ? (this.#lab.machines[ref.machine]?.hue ?? nothing) : nothing;
	}

	#frame(w: Win, content: (w: Win) => unknown, welcome?: Utility) {
		const behindWelcome = welcome && w.z < welcome.z && (w.kind === "rack" || w.kind === "topology");
		const shown = visible(w) && !behindWelcome;
		const ref = w.kind === "console" ? parseSessionId(w.session) : null,
			m = ref && this.#lab.machines[ref.machine],
			title = w.kind === "console" ? (m?.name ?? w.session) : w.kind === "capture" ? "Packet capture" : label(w);
		return html`<section class="dt-window" tabindex="-1" aria-label=${label(w)} data-window=${w.id} data-kind=${w.kind} data-active=${this.active === w.id} data-max=${w.state === "max"} data-hue=${m?.hue ?? nothing} ?hidden=${!shown && !this.#flights.has(w.id)} ?inert=${!shown} style=${`${rect(this.#box(w))};z-index:${this.#flights.has(w.id) ? Math.max(...this.windows.map((w) => w.z)) + 1 : w.z}`} @pointerdown=${(e: PointerEvent) => this.#grab(e, w)}>
		<header class="dt-title" tabindex="0" @dblclick=${(e: MouseEvent) => {
			if (e.target instanceof Element && !e.target.closest("button")) this.maximise(w);
		}}>${icon(mark(w))}<b>${title}</b>${ref ? html`<span class="dt-session">${ref.shell ? `terminal ${ref.shell}` : "terminal"}</span>` : nothing}
		<span class="dt-meta">${m ? addressText(m) : w.kind === "capture" ? w.on : ""}</span>
		<button class="icon" aria-label=${`Minimize ${label(w)}`} title="Minimize" @click=${() => this.minimise(w)}>${parkIcon}</button><button class="icon" aria-label=${`${w.state === "max" ? "Restore" : "Maximize"} ${label(w)}`} title=${w.state === "max" ? "Restore" : "Maximize"} @click=${() => this.maximise(w)}>${w.state === "max" ? restoreIcon : maximiseIcon}</button><button class="icon dt-close" aria-label=${`Close ${label(w)}`} title="Close window" @click=${() => this.close(w)}>${closeIcon}</button></header>
		<div class="dt-interior">${content(w)}</div>${w.state === "open" ? edges.map((d) => html`<i data-edge=${d}></i>`) : nothing}</section>`;
	}

	/** The snap guide and every window's frame, with `content` inside each. */
	frames(content: (w: Win) => unknown): TemplateResult {
		const welcome = this.#utilities.find((w) => w.kind === "welcome" && visible(w));
		return html`${this.#snap ? html`<div class="dt-snap" data-side=${this.#snap}></div>` : nothing}${repeat(
			this.windows,
			(w) => w.id,
			(w) => this.#frame(w, content, welcome),
		)}`;
	}

	get minimized(): Win[] {
		return this.windows.filter((w) => w.state === "mini");
	}

	dock(): TemplateResult {
		const minimized = this.minimized;
		return html`<nav class="dt-dock" aria-label="Minimized windows" ?hidden=${!minimized.length}>${minimized.map(
			(w) =>
				html`<button data-restore=${w.id} data-hue=${this.#hue(w)} title=${`Restore ${label(w)}`} aria-label=${`Restore ${label(w)} from dock`} data-kind=${w.kind} @click=${() => this.raise(w, true)}>${icon(mark(w))}<span>${w.kind === "console" ? terminalLabel(w.session, true) : label(w)}</span></button>`,
		)}</nav>`;
	}
}
