import { html, nothing, type TemplateResult } from "lit";
import { isLineError, type Result, shellOpened } from "../../commands/index.ts";
import {
	ACCEPTS,
	type LabState,
	type Machine,
	machineList,
	parseSessionId,
	type SessionId,
	selectFocused,
	type WindowAsk,
} from "../../model/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import type { ExerciseDocument } from "../exercise/format.ts";
import type { ExerciseActions } from "../exercise/view.ts";
import type { SpawnChoice } from "../spawn-form/form.ts";
import type { DesktopActions, Launch, Ping } from "./actions.ts";
import type { PatchRequest } from "./forms.ts";
import { about } from "./guides.ts";
import { launcherMark } from "./icons.ts";
import { type Box, startupBoxes } from "./layout.ts";
import { MenuController } from "./menus.ts";
import { peerPing } from "./peer-ping.ts";
import type { Device, Selection } from "./topology.ts";
import { visible, type Win, WindowManager } from "./windows.ts";
import "../command-bar/command-bar.ts";
import "../terminal/terminal.ts";
import "../capture/capture.ts";
import "../spawn-form/spawn-form.ts";
import "../agent-panel/agent-panel.ts";
import "./desktop.css";
import "./forms.ts";
import "./machine-config.ts";
import "./machine-wizard.ts";
import "./rack.ts";
import "./status-bar.ts";
import "./switch-details.ts";
import "./topology.ts";

/**
 * The lab as a desktop: the top bar, the windows, the dock and the menus. It
 * opens and closes windows as the lab changes and as commands ask, and gives
 * each window's contents a way to ask for more windows.
 */
class Desktop extends UnlabElement {
	readonly #windows = new WindowManager(this, (session) => void this.#run(`focus ${session}`));
	readonly #desk: DesktopActions = {
		inspect: (device) => this.#inspect(device),
		terminal: (machine, extra) => void this.#terminal(machine, extra),
		capture: (on) => this.#windows.capture(on),
		patch: (source, destination) => this.#patch(source, destination),
		launch: (action) => this.#launch(action),
		run: (line) => this.#run(line),
		ping: (machine) => this.#ping(machine),
		deviceMenu: (event, device) => this.#menus.deviceMenu(event, device),
		toggleAdd: () => this.#menus.toggleAdd(),
	};
	readonly #menus = new MenuController(this, this.#windows, this.#desk);
	/** The device the Topology window shows as chosen. */
	#picked: Selection | null = null;
	readonly #pickOnMap = (picked: Selection) => {
		if (picked.kind !== "port") this.#inspect(picked);
	};
	#patchRequest: PatchRequest = { source: "", destination: "" };
	/** The window Patch cable was opened over, which takes focus again once the cable is patched. */
	#patchOrigin = "";
	#exercise?: { document: ExerciseDocument; actions: ExerciseActions };

	showExercise(document: ExerciseDocument, actions: Omit<ExerciseActions, "openManual">) {
		this.#exercise = {
			document,
			actions: { ...actions, openManual: (chapter, anchor) => void this.#openManual(chapter, anchor) },
		};
		this.#windows.open("exercise", `Exercise · ${document.title}`);
	}

	async #openManual(chapter: string, anchor: string) {
		try {
			await import("../manual/manual.ts");
			this.#windows.open("manual");
			await this.updateComplete;
			await this.querySelector("unlab-manual")?.navigate(chapter, anchor);
		} catch {
			this.#tell("Could not open the Manual");
		}
	}

	#notice = "";
	#toast = 0;
	#clean = new AbortController();
	#unsubscribe?: () => void;

	constructor() {
		super();
		// What the frames, the dock and the menus are drawn from. Each window's contents select their own.
		for (const slice of ["machines", "rail", "switches", "switchCables", "sessions", "keyboard"] as const)
			new Select(this, (s) => s[slice]);
	}

	get #lab(): LabState {
		return this.app.store.state;
	}

	override connectedCallback() {
		super.connectedCallback();
		if (this.#clean.signal.aborted) this.#clean = new AbortController();
		const name = selectFocused(this.#lab) ?? this.#lab.rail[0];
		if (name) {
			this.#picked = { kind: "machine", name };
			if (!this.#windows.hasOwnLayout) this.#openConsoles(name);
		}
		let previous = this.#lab;
		let log = previous.log;
		const pending: WindowAsk[] = [];
		const stopCommands = this.app.store.subscribe(() => {
			if (log === this.#lab.log) return;
			log = this.#lab.log;
			const command = log.at(-1);
			const ask = command?.outcome === "ok" ? command.window : null;
			if (ask && (ask.kind === "inspector" || command?.source !== "button")) pending.push(ask);
		}, "commit");
		const stopFrames = this.app.store.subscribe(() => {
			const before = previous;
			previous = this.#lab;
			this.#follow(before, previous, pending.splice(0));
		});
		this.#unsubscribe = () => {
			stopCommands();
			stopFrames();
			pending.length = 0;
		};
		if (this.#lab.view === "spawn") this.#launch("spawn");
		else if (this.#lab.rail.length === 0) this.#windows.open("welcome");
		if (this.#lab.agentPanel) this.#windows.open("agent");
		this.#restoreShells();
	}

	protected override firstUpdated() {
		const work = this.querySelector(".dt-work");
		if (work) this.#windows.observe(work);
	}

	override disconnectedCallback() {
		this.#clean.abort();
		this.#unsubscribe?.();
		clearTimeout(this.#toast);
		super.disconnectedCallback();
	}

	/** Opens and closes windows as the lab changed from `before` to `next`. */
	#follow(before: LabState, next: LabState, commands: readonly WindowAsk[]) {
		if (next.sessions !== before.sessions) this.#windows.reconcileShells(next.sessions);
		if (next.rail !== before.rail || next.switches !== before.switches) {
			this.#windows.align(next);
			if (this.#picked?.kind === "switch" && !next.switches.includes(this.#picked.name)) this.#picked = null;
		}
		if (before.rail.length === 0 && next.rail.length > 0) this.#windows.dismiss("welcome");
		if (before.rail.length > 0 && next.rail.length === 0) this.#windows.open("welcome");
		if (next.rail !== before.rail) {
			const added = next.rail.filter((name) => !before.machines[name]);
			const fromWizard = before.view === "spawn";
			const firstBoot = !before.rail.length;
			const boxes = startupBoxes();
			const columns = boxes.narrow ? 1 : 2;
			for (const [index, name] of added.entries()) {
				const machine = next.machines[name];
				if (!machine) continue;
				let box: Box | undefined;
				if ((firstBoot || fromWizard) && index < columns) box = boxes.terminal(index);
				else if (fromWizard) {
					const base = boxes.terminal(index % columns);
					const offset = Math.min(Math.floor(index / columns) * 32, base.h - 128);
					box = { ...base, y: base.y + offset, h: base.h - offset };
				}
				const win = this.#windows.showSession(machine.activeSession, fromWizard && index === added.length - 1, box);
				if (firstBoot && !fromWizard && index >= columns) this.#windows.park(win);
			}
		}
		for (const asked of commands) {
			if (asked.kind === "inspector") this.#windows.open("inspector");
			if (asked.kind === "terminal" && next.sessions[asked.session]) {
				const focused = selectFocused(next);
				const keyboard = focused !== null && next.machines[focused]?.activeSession === asked.session;
				const w = this.#windows.showSession(asked.session, keyboard);
				if (asked.max) this.#windows.maximise(w);
			}
		}
		if (next.view !== before.view) {
			if (next.view === "spawn") {
				this.#windows.dismiss("welcome");
				this.#windows.open("spawn");
			} else {
				this.#windows.dismiss("spawn");
				if (next.rail.length === 0) this.#windows.open("welcome");
			}
		}
		if (next.agentPanel !== before.agentPanel) {
			if (next.agentPanel) this.#windows.open("agent");
			else this.#windows.dismiss("agent");
		}
	}

	/** A lab with no desktop of its own yet opens each console as a first boot does: an agent reads a console only once it is drawn. */
	#openConsoles(focused: Machine["name"]) {
		const boxes = startupBoxes();
		const columns = boxes.narrow ? 1 : 2;
		const names = [focused, ...this.#lab.rail.filter((n) => n !== focused)];
		for (const [index, name] of names.entries()) {
			const session = this.#lab.machines[name]?.activeSession;
			if (!session) continue;
			const win = this.#windows.showSession(session, false, index < columns ? boxes.terminal(index) : undefined);
			if (index >= columns) win.state = "mini";
		}
		const front = this.#lab.machines[focused]?.activeSession;
		if (front) this.#windows.showSession(front, false);
	}

	#restoreShells() {
		// A reload restarts the guests. Recreate one shell for each saved secondary terminal window.
		for (const machine of this.#lab.rail) void this.#restoreMachineShells(machine);
	}

	async #restoreMachineShells(machine: Machine["name"]) {
		const windows = this.#windows.items.filter(
			(w) =>
				w.kind === "console" &&
				this.#windows.restoring(w) &&
				parseSessionId(w.session)?.machine === machine &&
				parseSessionId(w.session)?.shell,
		);
		if (!windows.length) return;
		const number = this.#lab.machines[machine]?.n;
		const signal = this.#clean.signal;
		try {
			await this.app.store.until(
				(s) => s.machines[machine]?.n !== number || s.machines[machine]?.life.phase === "ready",
				signal,
			);
			for (const w of windows) {
				const m = this.#lab.machines[machine];
				if (!m || m.n !== number || m.life.phase !== "ready" || signal.aborted) return;
				if (w.kind !== "console" || !this.#windows.items.includes(w) || w.state === "closed") continue;
				const session = shellOpened(await this.#run(`sh ${machine}`));
				if (!session) return;
				const current = this.#lab.machines[machine];
				if (signal.aborted || !current || current.n !== number || current.life.phase !== "ready") return;
				if (!this.#windows.items.some((item) => item === w && item.state !== "closed")) continue;
				if (!this.#lab.sessions[session]) continue;
				this.#windows.bindSession(w, session);
			}
		} catch (error) {
			if (!signal.aborted) this.#tell(error instanceof Error ? error.message : String(error));
		}
	}

	async #terminal(name: string, extra = false) {
		const n = this.#lab.rail.find((n) => n === name),
			m = n && this.#lab.machines[n];
		if (!m) return;
		const same = this.#windows.items.filter((w) => w.kind === "console" && w.session.startsWith(`${name}:`));
		const old = same.find((w) => w.state !== "closed") ?? same[0];
		if (old && !extra) {
			this.#windows.raise(old, true);
			return;
		}
		let session: SessionId | undefined = m.sessions.find(
			(id) => !same.some((w) => w.kind === "console" && w.session === id),
		);
		if (!session) {
			const opened = shellOpened(await this.#run(`sh ${name}`));
			session = this.#lab.machines[m.name]?.sessions.find((s) => s === opened);
		}
		if (session) this.#windows.showSession(session);
	}

	#tell(text: string) {
		this.#notice = text;
		clearTimeout(this.#toast);
		this.#toast = window.setTimeout(() => {
			this.#notice = "";
			this.requestUpdate();
		}, 4500);
		this.requestUpdate();
	}

	async #run(line: string): Promise<Result | null> {
		const r = await this.app.commands.run(line, "button");
		if (isLineError(r) || r.kind === "failed") {
			this.#tell(isLineError(r) ? r.message : r.error.message);
			return null;
		}
		return r;
	}

	#launch(action: Launch) {
		if (action === "console" || action === "capture") {
			this.#menus.openLauncher(action);
			return;
		}
		this.#menus.openLauncher(null);
		if (action === "rack" || action === "topology") this.#windows.showRack(action);
		else if (action === "note") this.#windows.note();
		else if (action === "spawn") {
			this.app.store.dispatchUi({ type: "ui/view", view: "spawn" });
			this.#windows.open("spawn");
		} else if (action === "agent") {
			this.app.store.dispatchUi({ type: "ui/agent-panel", open: true });
			this.#windows.open("agent");
		} else if (action === "manual") {
			this.#windows.open("manual");
			void import("../manual/manual.ts").catch(() => {
				this.#windows.dismiss("manual");
				this.#tell("Could not open the Manual");
			});
		} else {
			if (action === "patch") this.#patchOrigin = this.#windows.active;
			this.#windows.open(action);
		}
	}

	#inspect(device: Device) {
		if (device.kind === "machine") {
			const machine = this.#lab.machines[device.name];
			if (!machine) return;
			this.#picked = device;
			this.#windows.configure(machine.name, machine.n);
			return;
		}
		if (!this.#lab.switches.includes(device.name)) return;
		this.#picked = device;
		this.#windows.details(device.name);
	}

	#patch(source = "", destination = "") {
		this.#patchRequest = { source, destination };
		this.#launch("patch");
	}

	readonly #patched = () => {
		this.#windows.dismiss("patch");
		const origin = this.#windows.windows.find((w) => w.id === this.#patchOrigin && visible(w));
		if (origin) this.#windows.raise(origin);
		else this.#windows.showRack();
	};

	readonly #switchAdded = () => {
		this.#windows.dismiss("switch");
		this.#windows.showRack();
	};

	readonly #customize = (choice: SpawnChoice) => {
		this.#windows.spawnChoice = choice;
		this.#launch("spawn");
	};

	#ping(m: Machine): Ping {
		const { label, line } = peerPing(m.name, machineList(this.#lab));
		return {
			label,
			disabled: !line || !ACCEPTS[m.life.phase].commands,
			run: () => {
				if (!line) return;
				this.#windows.showSession(m.activeSession);
				void this.#run(line);
			},
		};
	}

	#content(w: Win) {
		switch (w.kind) {
			case "switch-details":
				return html`<unlab-switch-details .switch=${w.name} .desk=${this.#desk} .actionsOpen=${this.#menus.actionsOpenOn(w.name)}></unlab-switch-details>`;
			case "inspector":
				return html`<unlab-capture mode="full"></unlab-capture>`;
			case "config":
				return html`<unlab-machine-config .machine=${w.name} .desk=${this.#desk} .actionsOpen=${this.#menus.actionsOpenOn(w.name)}></unlab-machine-config>`;
			case "topology":
				return html`<unlab-topology class="dt-map n-network" .selected=${this.#picked} .pick=${this.#pickOnMap}></unlab-topology>`;
			case "rack":
				return html`<unlab-rack .desk=${this.#desk} .adding=${this.#menus.adding}></unlab-rack>`;
			case "welcome":
				return html`<unlab-spawn-form .customize=${this.#customize}></unlab-spawn-form>`;
			case "spawn":
				return html`<unlab-machine-wizard .initialChoice=${this.#windows.spawnChoice}></unlab-machine-wizard>`;
			case "ssh":
				return html`<unlab-ssh-guide></unlab-ssh-guide>`;
			case "exercise":
				return this.#exercise
					? html`<unlab-exercise .exercise=${this.#exercise.document} .actions=${this.#exercise.actions}></unlab-exercise>`
					: nothing;
			case "manual":
				return html`<unlab-manual></unlab-manual>`;
			case "about":
				return about;
			case "agent":
				return html`<unlab-agent-panel></unlab-agent-panel>`;
			case "switch":
				return html`<unlab-switch-form .desk=${this.#desk} .done=${this.#switchAdded}></unlab-switch-form>`;
			case "patch":
				return html`<unlab-patch-form .request=${this.#patchRequest} .desk=${this.#desk} .done=${this.#patched}></unlab-patch-form>`;
			case "note":
				return html`<textarea class="dt-notepad" aria-label="Note text" placeholder="Write a note…" .value=${w.text} @input=${(
					e: Event,
				) => {
					if (e.target instanceof HTMLTextAreaElement) {
						w.text = e.target.value;
						this.#windows.save();
					}
				}}></textarea>`;
			case "capture":
				return html`<unlab-capture mode="dock" on-switch=${w.on}></unlab-capture>`;
			case "console": {
				const lab = this.#lab,
					ref = parseSessionId(w.session),
					m = ref && lab.machines[ref.machine];
				const shown = visible(w);
				return ref && !this.#windows.restoring(w) && lab.sessions[ref.session]
					? html`<unlab-terminal .session=${ref.session} .visible=${shown || this.#windows.flies(w)} .focused=${m?.life.phase === "ready" && shown && this.#windows.typing === w.id && lab.keyboard.kind !== "bar"}></unlab-terminal>`
					: html`<p class="dt-pending">${m?.life.phase ?? "Opening terminal"}</p>`;
			}
		}
	}

	override render(): TemplateResult {
		const menus = this.#menus,
			windows = this.#windows;
		return html`<header class="dt-panel"><div class="dt-launcher"><button class="dt-logo" aria-label="Lab menu" aria-haspopup="menu" aria-expanded=${menus.launcherOpen} @click=${() => menus.openLauncher(menus.launcherOpen ? null : "main")} title="unLAB menu">${launcherMark}</button>${menus.launcherView()}</div><unlab-command-bar idle-placeholder="Command palette"></unlab-command-bar><unlab-status-bar></unlab-status-bar></header>
		<main class="dt-work" tabindex="-1" @contextmenu=${menus.openContext} aria-label="Lab desktop" data-docked=${windows.minimized.length > 0} data-animating=${windows.animating}>${windows.frames((w) => this.#content(w))}</main>
		${windows.dock()}${menus.contextView()}
		${windows.unsaved ? html`<div class="dt-unsaved" role="alert"><span>Notes and window changes are not saved. Keep this tab open. Copy or shorten large notes, then retry.</span><button class="button" @click=${() => windows.save()}>Retry save</button></div>` : nothing}
		${this.#notice ? html`<div class="dt-toast" role="status">${this.#notice}</div>` : nothing}`;
	}
}
customElements.define("unlab-desktop", Desktop);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-desktop": Desktop;
	}
}
