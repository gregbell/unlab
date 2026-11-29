import { html, nothing, type ReactiveController, type TemplateResult } from "lit";
import { ACCEPTS, DEFAULT_SWITCH, type LabState, selectPorts } from "../../model/index.ts";
import { closeIcon, maximiseIcon, parkIcon, restoreIcon } from "../base/icons.ts";
import type { DesktopActions } from "./actions.ts";
import { type Icon, icon } from "./icons.ts";
import type { Point } from "./layout.ts";
import type { Device } from "./topology.ts";
import { cap, label, mark, utilityTitle, visible, type WindowManager, type WindowsHost } from "./windows.ts";

type ContextTarget = Device | { kind: "window"; id: string } | { kind: "desktop" };
/** The lab menu, or one of its submenus. */
type Launcher = "main" | "console" | "capture" | null;

const LAUNCHES = [
	["rack", "Rack manager", "rack"],
	["topology", "Topology", "network"],
	["spawn", "Add machines…", "machine"],
	["switch", "Add switch…", "switch"],
	["patch", "Patch cable…", "patch"],
	["console", "New terminal", "console"],
	["capture", "Packet capture", "capture"],
	["note", "New note", "note"],
	["agent", utilityTitle("agent"), "agent"],
	["ssh", utilityTitle("ssh"), "ssh"],
	["manual", utilityTitle("manual"), "manual"],
	["about", utilityTitle("about"), "about"],
] as const;

/**
 * The desktop's three menus: the lab menu with its submenus, the context
 * menu of a device, window or the desktop, and Rack manager's Add menu. One
 * key handler and one outside press serve all three, so which one Escape
 * closes stays the same however they were opened.
 */
export class MenuController implements ReactiveController {
	readonly #host: WindowsHost;
	readonly #windows: WindowManager;
	readonly #desk: DesktopActions;
	#launcher: Launcher = null;
	#timer = 0;
	/** Rack manager's Add menu is open. */
	adding = false;
	#context: { target: ContextTarget; anchor: HTMLElement; position: Point } | null = null;
	#contextTerminals = false;
	#clean = new AbortController();

	constructor(host: WindowsHost, windows: WindowManager, desk: DesktopActions) {
		this.#host = host;
		this.#windows = windows;
		this.#desk = desk;
		host.addController(this);
	}

	hostConnected(): void {
		if (this.#clean.signal.aborted) this.#clean = new AbortController();
		const opts = { signal: this.#clean.signal };
		window.addEventListener("pointerdown", this.#outside, { ...opts, capture: true });
		window.addEventListener("keydown", this.#keys, opts);
	}

	hostDisconnected(): void {
		this.#clean.abort();
		clearTimeout(this.#timer);
	}

	get #lab(): LabState {
		return this.#host.app.store.state;
	}

	get launcherOpen(): boolean {
		return this.#launcher !== null;
	}

	/** Whether a device's actions are open from its More actions button. */
	actionsOpenOn(name: string): boolean {
		return this.#context?.anchor.dataset.deviceActions === name;
	}

	#liveContext() {
		const context = this.#context;
		if (!context) return null;
		const target = context.target;
		const live =
			target.kind === "desktop" ||
			(target.kind === "machine" && !!this.#lab.machines[target.name]) ||
			(target.kind === "switch" && this.#lab.switches.includes(target.name)) ||
			(target.kind === "window" && this.#windows.windows.some((w) => w.id === target.id && visible(w)));
		if (live) return context;
		this.closeContext();
		return null;
	}

	openLauncher(m: Launcher, keyboard = true): void {
		clearTimeout(this.#timer);
		this.#launcher = m;
		this.#windows.typing = null;
		this.#host.requestUpdate();
		void this.#host.updateComplete.then(() => {
			if (m && keyboard)
				this.#host
					.querySelector<HTMLElement>(m === "main" ? ".dt-root-menu > .dt-entry > button" : ".dt-flyout button")
					?.focus();
		});
	}

	toggleAdd(): void {
		this.adding = !this.adding;
		this.#host.requestUpdate();
	}

	readonly openContext = (e: MouseEvent | KeyboardEvent): void => {
		const el = e.target;
		if (!(el instanceof HTMLElement || el instanceof SVGElement)) return;
		const work = this.#host.querySelector(".dt-work");
		if (!work?.contains(el)) return;
		const device = el.closest<HTMLElement>("[data-machine],[data-switch]"),
			title = el.closest<HTMLElement>(".dt-title");
		const w = this.#windows.windows.find((w) => w.id === el.closest<HTMLElement>(".dt-window")?.dataset.window);
		const lab = this.#lab;
		let target: ContextTarget, anchor: HTMLElement;
		if (device) {
			const m = lab.rail.find((n) => n === device.dataset.machine),
				sw = lab.switches.find((n) => n === device.dataset.switch);
			if (m) target = { kind: "machine", name: m };
			else if (sw) target = { kind: "switch", name: sw };
			else return;
			anchor = device.querySelector<HTMLButtonElement>(".dt-device") ?? device;
		} else if (w && title) {
			target = { kind: "window", id: w.id };
			anchor = title;
		} else if (el === work && el instanceof HTMLElement) {
			target = { kind: "desktop" };
			anchor = el;
		} else return;
		e.preventDefault();
		clearTimeout(this.#timer);
		this.#launcher = null;
		this.adding = false;
		if (w) this.#windows.raise(w);
		const r = anchor.getBoundingClientRect();
		const position =
			e instanceof MouseEvent && (e.clientX || e.clientY)
				? { x: e.clientX, y: e.clientY }
				: { x: r.left + 8, y: r.top + Math.min(r.height, 30) };
		this.#showContext(target, anchor, position);
	};

	/** Opens the device's actions under its More actions button, or closes them when they are open there. */
	deviceMenu(e: Event, target: Device): void {
		const button = e.currentTarget;
		if (!(button instanceof HTMLButtonElement)) return;
		if (this.#context?.anchor === button) {
			this.closeContext(true);
			return;
		}
		const bounds = button.getBoundingClientRect();
		this.#showContext(target, button, { x: bounds.right, y: bounds.bottom + 4 }, true);
	}

	#showContext(target: ContextTarget, anchor: HTMLElement, position: Point, fromButton = false) {
		const context = { target, anchor, position };
		this.#contextTerminals = false;
		this.#context = context;
		this.#host.requestUpdate();
		void this.#host.updateComplete.then(() => {
			if (this.#context !== context) return;
			const menu = this.#host.querySelector<HTMLElement>(".dt-context");
			if (!menu) return;
			const x = fromButton ? position.x - menu.offsetWidth : position.x;
			const y =
				fromButton && position.y + menu.offsetHeight > innerHeight - 5
					? anchor.getBoundingClientRect().top - menu.offsetHeight - 4
					: position.y;
			menu.style.left = `${cap(x, 5, innerWidth - menu.offsetWidth - 5)}px`;
			menu.style.top = `${cap(y, 5, innerHeight - menu.offsetHeight - 5)}px`;
			menu.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
		});
	}

	closeContext(back = false): void {
		if (back) this.#context?.anchor.focus({ preventScroll: true });
		this.#context = null;
		this.#host.requestUpdate();
	}

	async #openContextTerminals(focus: boolean) {
		if (!this.#lab.rail.length) return;
		this.#contextTerminals = true;
		this.#host.requestUpdate();
		await this.#host.updateComplete;
		const parent = this.#host.querySelector<HTMLElement>(".dt-context [data-submenu]");
		const flyout = this.#host.querySelector<HTMLElement>(".dt-context .dt-flyout");
		if (!parent || !flyout) return;
		const r = parent.getBoundingClientRect();
		const x = r.right + flyout.offsetWidth + 5 <= innerWidth ? r.right : r.left - flyout.offsetWidth;
		flyout.style.left = `${cap(x, 5, innerWidth - flyout.offsetWidth - 5)}px`;
		flyout.style.top = `${cap(r.top - 5, 5, innerHeight - flyout.offsetHeight - 5)}px`;
		if (focus) flyout.querySelector("button")?.focus();
	}

	#contextKeys(e: KeyboardEvent) {
		const trigger = this.#host.querySelector<HTMLButtonElement>(".dt-context [data-submenu]");
		if (e.key === "ArrowRight" && trigger && document.activeElement === trigger) {
			e.preventDefault();
			void this.#openContextTerminals(true);
			return;
		}
		if (this.#contextTerminals && (e.key === "ArrowLeft" || e.key === "Escape")) {
			e.preventDefault();
			this.#contextTerminals = false;
			this.#host.requestUpdate();
			trigger?.focus();
			return;
		}
		if (e.key === "Escape" || e.key === "Tab") {
			this.closeContext(true);
			if (e.key === "Escape") e.preventDefault();
			return;
		}
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
		e.preventDefault();
		const inFlyout = document.activeElement?.closest(".dt-context .dt-flyout");
		const buttons = Array.from(
			this.#host.querySelectorAll<HTMLButtonElement>(
				inFlyout ? ".dt-context .dt-flyout > button:enabled" : ".dt-context > button:enabled",
			),
		);
		if (!inFlyout && this.#contextTerminals) {
			this.#contextTerminals = false;
			this.#host.requestUpdate();
		}
		const at = document.activeElement instanceof HTMLButtonElement ? buttons.indexOf(document.activeElement) : -1;
		buttons[
			e.key === "Home"
				? 0
				: e.key === "End"
					? buttons.length - 1
					: (at + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length
		]?.focus();
	}

	readonly #outside = (e: PointerEvent) => {
		if (this.#context && e.target instanceof Element && !e.target.closest(".dt-context, [data-device-actions]"))
			this.closeContext();
		if (this.adding && e.target instanceof Element && !e.target.closest(".dt-rack-actions")) {
			this.adding = false;
			this.#host.requestUpdate();
		}
		if (this.#launcher && e.target instanceof Element && !e.target.closest(".dt-launcher")) {
			this.#launcher = null;
			this.#host.requestUpdate();
		}
	};

	readonly #keys = (e: KeyboardEvent) => {
		if (this.#liveContext()) {
			this.#contextKeys(e);
			return;
		}
		if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
			this.openContext(e);
			return;
		}
		if (this.adding && e.key === "Escape") {
			this.adding = false;
			this.#host.requestUpdate();
		}
		if (!this.#launcher) return;
		const el = document.activeElement,
			child = el?.closest(".dt-flyout"),
			parent = el?.closest<HTMLButtonElement>("[data-submenu]");
		const buttons = Array.from(
			this.#host.querySelectorAll<HTMLButtonElement>(
				child ? ".dt-flyout > button" : ".dt-root-menu > .dt-entry > button",
			),
		);
		if ((e.key === "Escape" && this.#launcher !== "main") || (e.key === "ArrowLeft" && child)) {
			e.preventDefault();
			const was = this.#launcher;
			this.openLauncher("main", false);
			this.#host.querySelector<HTMLButtonElement>(`[data-submenu="${was}"]`)?.focus();
		} else if (e.key === "Escape") {
			this.openLauncher(null);
			this.#host.querySelector<HTMLButtonElement>(".dt-logo")?.focus();
		} else if (e.key === "ArrowRight" && parent) {
			e.preventDefault();
			this.openLauncher(parent.dataset.submenu === "console" ? "console" : "capture");
		} else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
			e.preventDefault();
			const at = buttons.indexOf(el as HTMLButtonElement);
			const next =
				e.key === "Home"
					? 0
					: e.key === "End"
						? buttons.length - 1
						: (at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
			if (!child) this.openLauncher("main", false);
			buttons[next]?.focus();
		} else if (e.key === "Tab") this.openLauncher(null, false);
	};

	#hover(menu: Exclude<Launcher, null>, e: PointerEvent) {
		if (e.pointerType !== "mouse") return;
		clearTimeout(this.#timer);
		if (this.#launcher !== menu) this.#timer = window.setTimeout(() => this.openLauncher(menu, false), 135);
	}

	#terminalFlyout(close: () => void) {
		const lab = this.#lab;
		return html`<div class="dt-menu dt-flyout" role="menu" aria-label="New terminal">${lab.rail.map(
			(name) =>
				html`<button role="menuitem" data-hue=${lab.machines[name]?.hue ?? nothing} @click=${() => {
					close();
					this.#desk.terminal(name, true);
				}}>${icon("console")}${name}</button>`,
		)}</div>`;
	}

	/** The lab menu while it is open. */
	launcherView(): TemplateResult | typeof nothing {
		if (!this.#launcher) return nothing;
		return html`<div class="dt-menu dt-root-menu" role="menu" aria-label="Lab menu">${LAUNCHES.map(
			([action, title, glyph]) => {
				const sub = action === "console" || action === "capture",
					expanded = sub && this.#launcher === action;
				return html`<div class="dt-entry" @pointerenter=${(e: PointerEvent) => this.#hover(sub ? action : "main", e)} @pointerleave=${() => clearTimeout(this.#timer)}>
				<button role="menuitem" aria-haspopup=${sub ? "menu" : nothing} aria-expanded=${sub ? expanded : nothing} data-submenu=${sub ? action : nothing} @click=${() => this.#desk.launch(action)}>${icon(glyph)}${title}${sub ? html`<span aria-hidden="true">›</span>` : nothing}</button>
				${
					expanded
						? action === "console"
							? this.#terminalFlyout(() => this.openLauncher(null))
							: html`<div class="dt-menu dt-flyout" role="menu" aria-label=${title}><button role="menuitem" @click=${() => this.#desk.launch("inspector")}>${icon("capture")}Packet inspector</button>${this.#lab.switches.map(
									(name) =>
										html`<button role="menuitem" @click=${() => {
											this.openLauncher(null);
											this.#desk.capture(name);
										}}>${icon(glyph)}${name}</button>`,
								)}</div>`
						: nothing
				}
			</div>`;
			},
		)}</div>`;
	}

	/** The context menu while it is open. */
	contextView(): TemplateResult | typeof nothing {
		const context = this.#liveContext();
		if (!context) return nothing;
		const { target, position, anchor } = context;
		const lab = this.#lab;
		const desk = this.#desk;
		const action = (name: string, glyph: ReturnType<typeof icon>, fn: () => void, disabled = false) =>
			html`<button role="menuitem" @pointerenter=${() => {
				if (this.#contextTerminals) {
					this.#contextTerminals = false;
					this.#host.requestUpdate();
				}
			}} ?disabled=${disabled} @click=${() => {
				this.closeContext(true);
				fn();
			}}>${glyph}${name}</button>`;
		let entries: ReturnType<typeof action>[];
		let title: string;
		let glyph: Icon;
		switch (target.kind) {
			case "window": {
				const w = this.#windows.windows.find((w) => w.id === target.id);
				if (!w) return nothing;
				title = label(w);
				glyph = mark(w);
				entries = [
					action(w.state === "max" ? "Restore size" : "Maximize", w.state === "max" ? restoreIcon : maximiseIcon, () =>
						this.#windows.maximise(w),
					),
					action("Minimize", parkIcon, () => this.#windows.minimise(w)),
					action("Close window", closeIcon, () => this.#windows.close(w)),
				];
				break;
			}
			case "machine": {
				const machine = lab.machines[target.name];
				if (!machine) return nothing;
				const ping = desk.ping(machine);
				const accepts = ACCEPTS[machine.life.phase];
				title = target.name;
				glyph = target.kind;
				entries = [
					...(anchor.hasAttribute("data-device-actions")
						? []
						: [action("Configuration", icon("machine"), () => desk.inspect(target))]),
					action("Open terminal", icon("console"), () => desk.terminal(target.name)),
					action("New terminal", icon("plus"), () => desk.terminal(target.name, true)),
					action(ping.label, icon("network"), ping.run, ping.disabled),
					html`<hr>`,
					...(accepts.boot
						? [action("Boot", icon("power"), () => void desk.run(`boot ${machine.name}`))]
						: [
								action("Reboot", icon("reboot"), () => void desk.run(`reboot ${machine.name}`), !accepts.commands),
								action("Power off", icon("power"), () => void desk.run(`poweroff ${machine.name}`), !accepts.commands),
							]),
					html`<hr>`,
					action(
						"Delete VM…",
						icon("trash"),
						() => this.#host.app.commands.confirmInBar(`rm ${machine.name}`),
						!accepts.remove,
					),
				];
				break;
			}
			case "switch": {
				if (!lab.switches.includes(target.name)) return nothing;
				title = target.name;
				glyph = target.kind;
				const free = selectPorts(target.name)(lab).find((p) => p.state === "empty");
				entries = [
					...(anchor.hasAttribute("data-device-actions")
						? []
						: [action("Switch details", icon("switch"), () => desk.inspect(target))]),
					action("Open capture", icon("capture"), () => desk.capture(target.name)),
					action(
						"Patch cable…",
						icon("patch"),
						() => {
							if (free) desk.patch("", `${target.name}:${free.port}`);
						},
						!free,
					),
					html`<hr>`,
					action(
						"Delete switch…",
						icon("trash"),
						() => this.#host.app.commands.confirmInBar(`rmswitch ${target.name}`),
						target.name === DEFAULT_SWITCH,
					),
				];
				break;
			}
			case "desktop":
				title = "Desktop";
				glyph = "rack";
				entries = [
					action("Rack manager", icon("rack"), () => this.#windows.showRack()),
					action("Topology", icon("network"), () => this.#windows.showRack("topology")),
					action("Add machines…", icon("machine"), () => desk.launch("spawn")),
					html`<button role="menuitem" data-submenu="console" aria-haspopup="menu" aria-expanded=${this.#contextTerminals} ?disabled=${!lab.rail.length}
						@pointerenter=${(e: PointerEvent) => {
							if (e.pointerType === "mouse") void this.#openContextTerminals(false);
						}}
						@click=${() => this.#openContextTerminals(true)}>${icon("console")}New terminal<span aria-hidden="true">›</span></button>`,
					...(this.#contextTerminals ? [this.#terminalFlyout(() => this.closeContext(true))] : []),
				];
				break;
		}
		return html`<div class="dt-menu dt-context" role="menu" aria-label=${`${title} actions`} style=${`left:${position.x}px;top:${position.y}px`}><div class="dt-menu-caption" data-hue=${target.kind === "machine" ? (lab.machines[target.name]?.hue ?? nothing) : nothing}>${icon(glyph)}${title}</div>${entries}</div>`;
	}
}
