import { html, nothing, type TemplateResult } from "lit";
import { selectPorts, selectStorm, selectSubnets, treeWord } from "../../model/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import type { DesktopActions } from "./actions.ts";
import { icon } from "./icons.ts";
import { farEnd, taken, terminalButton } from "./parts.ts";
import type { Device } from "./topology.ts";

const ADDS = [
	["spawn", "Add machines…", "machine"],
	["switch", "Add switch…", "switch"],
	["patch", "Patch cable…", "patch"],
] as const;

/** Rack manager: each machine and switch, how it is doing, and a way into each. */
export class UnlabRack extends UnlabElement {
	static override properties = { desk: { attribute: false }, adding: { attribute: false } };
	declare desk: DesktopActions;
	/** The Add menu is open. */
	declare adding: boolean;

	constructor() {
		super();
		// What the rows, their port strips and the footer are drawn from.
		for (const slice of [
			"machines",
			"rail",
			"switches",
			"switchCables",
			"portVlans",
			"trees",
			"portCosts",
			"storms",
		] as const)
			new Select(this, (s) => s[slice]);
	}

	#row(device: Device) {
		const { name, kind } = device,
			lab = this.app.store.state;
		const machine = device.kind === "machine" ? lab.machines[device.name] : undefined;
		const ports = device.kind === "switch" ? selectPorts(device.name)(lab) : [];
		const storm = device.kind === "switch" && selectStorm(device.name)(lab);

		const detail = machine
			? `${machine.spec.image} · ${machine.spec.cpus ?? 1} vCPU · ${machine.spec.memMiB} MiB`
			: `${taken(ports)} / ${ports.length} ports · ${device.kind === "switch" ? selectSubnets(device.name)(lab) : ""}`;
		const summary =
			machine && machine.life.phase !== "ready"
				? `${detail} · ${machine.life.phase}`
				: storm
					? `${detail} · storming`
					: detail;
		const portLabels = ports.map((p) => {
			const held = p.machine?.label ?? (p.cable && `to ${farEnd(p.cable)}`);
			const said = [p.state, treeWord(p.tree), p.conditions].filter(Boolean);
			return [`Port ${p.port}`, ...(held ? [held, ...said] : ["Empty"])].join(" · ");
		});
		const portStrip = ports.length
			? html`<span class="dt-port-strip" aria-hidden="true">${ports.map(
					(p, i) => html`<span class="dt-port-block" data-state=${p.state} title=${portLabels[i]}></span>`,
				)}</span>`
			: nothing;
		return html`<div class="dt-row" data-machine=${machine ? name : nothing} data-switch=${kind === "switch" ? name : nothing} data-hue=${machine?.hue ?? nothing}>
		<div class="dt-row-main"><button class="dt-device" aria-description=${ports.length ? portLabels.join(". ") : nothing} @click=${() => this.desk.inspect(device)}><span class="visually-hidden">${kind === "machine" ? "Configure" : "Inspect"} </span>${icon(kind)}<span><span class="dt-device-name"><b>${name}</b>${portStrip}</span> <small>${summary}</small></span></button>
		${machine ? terminalButton(machine.name, this.desk) : device.kind === "switch" ? html`<button class="dt-primary" @click=${() => this.desk.capture(device.name)}>Open capture ↗</button>` : nothing}</div>
		</div>`;
	}

	override render(): TemplateResult {
		const lab = this.app.store.state,
			used = lab.switches.flatMap((on) => selectPorts(on)(lab)).filter((p) => p.state === "up").length;
		return html`<div class="dt-rackbar"><b>Equipment</b><button class="dt-map-open" @click=${() => this.desk.launch("topology")}>${icon("network")} Topology ↗</button><div class="dt-rack-actions"><button class="dt-add" aria-expanded=${this.adding} @click=${() => this.desk.toggleAdd()}>${icon("plus")} Add ${icon("chevron")}</button>
		${
			this.adding
				? html`<div class="dt-menu">${ADDS.map(
						([action, title, glyph]) =>
							html`<button @click=${() => {
								this.desk.toggleAdd();
								this.desk.launch(action);
							}}>${icon(glyph)}${title}</button>`,
					)}</div>`
				: nothing
		}</div></div>
		<div class="dt-rack-scroll"><div class="dt-group"><h3>Machines <span>${lab.rail.length}</span></h3>${lab.rail.map((name) => this.#row({ kind: "machine", name }))}</div>
		<div class="dt-group"><h3>Switches <span>${lab.switches.length}</span></h3>${lab.switches.map((name) => this.#row({ kind: "switch", name }))}</div></div>
		<footer class="dt-rackfoot"><span><i class="dt-led" data-ready=${used > 0}></i>${used} ${used === 1 ? "link" : "links"} up</span><span>${lab.switches.length} ${lab.switches.length === 1 ? "switch" : "switches"}</span></footer>`;
	}
}

customElements.define("unlab-rack", UnlabRack);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-rack": UnlabRack;
	}
}
