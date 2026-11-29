import { html, nothing, type TemplateResult } from "lit";
import {
	carriedWords,
	NOTHING_CARRIED,
	type SwitchName,
	selectPorts,
	selectStorm,
	selectSubnets,
	stpOn,
	treeRoleText,
	treeSummary,
	treeWord,
} from "../../model/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import type { DesktopActions } from "./actions.ts";
import { icon } from "./icons.ts";
import { actionsButton, farEnd, taken } from "./parts.ts";
import "./mac-table.ts";

/** A switch's Switch details window: its network, each port and its cable, and what it has learned. */
export class UnlabSwitchDetails extends UnlabElement {
	static override properties = {
		switch: { attribute: false },
		desk: { attribute: false },
		actionsOpen: { attribute: false },
	};
	declare switch: SwitchName;
	declare desk: DesktopActions;
	/** Its actions are open from its More actions button. */
	declare actionsOpen: boolean;
	#clock = 0;

	constructor() {
		super();
		// The ports, the spanning tree and any storm.
		for (const slice of [
			"machines",
			"rail",
			"switches",
			"switchCables",
			"portVlans",
			"trees",
			"portCosts",
			"storms",
			"stp",
			"priorities",
		] as const)
			new Select(this, (s) => s[slice]);
	}

	override connectedCallback(): void {
		super.connectedCallback();
		// What a cable with conditions has carried and dropped is the switches' to count, so it is read again each second.
		this.#clock = window.setInterval(() => this.requestUpdate(), 1000);
	}

	override disconnectedCallback(): void {
		clearInterval(this.#clock);
		super.disconnectedCallback();
	}

	override render(): TemplateResult {
		const name = this.switch,
			lab = this.app.store.state,
			desk = this.desk;
		const ports = selectPorts(name)(lab),
			storm = selectStorm(name)(lab),
			vlans = ports.some((p) => p.vlan),
			conditions = ports.some((p) => p.conditions),
			tree = treeSummary(lab, name),
			// What each port is in the spanning tree, and what it costs where that is set.
			steered = stpOn(lab, name) || ports.some((p) => p.cost),
			treeText = (p: (typeof ports)[number]) =>
				[treeRoleText(p.tree), p.cost && `cost ${p.cost}`].filter(Boolean).join(" · ") || "—",
			// What the cable does to frames, and what it has carried and dropped since.
			cableText = (p: (typeof ports)[number]) =>
				p.conditions
					? [
							p.conditions,
							...carriedWords(this.app.switch.carried({ switch: name, port: p.port }) ?? NOTHING_CARRIED),
						].join(" · ")
					: "—";
		return html`<div class="dt-config"><div class="dt-config-tools"><strong>${taken(ports)} / ${ports.length} ports connected${storm ? " · storming" : ""}</strong>
			<button class="dt-primary dt-terminal-icon" aria-label=${`Open capture for ${name}`} title="Open capture" @click=${() => desk.capture(name)}>${icon("capture")}</button>
			${actionsButton({ kind: "switch", name }, this.actionsOpen, desk)}</div>
			<h3>Network</h3><dl><div><dt>Subnets</dt><dd>${selectSubnets(name)(lab)}</dd></div>
			<div><dt>Links up</dt><dd>${ports.filter((p) => p.state === "up").length}</dd></div>
			${storm ? html`<div><dt>Storm</dt><dd>${storm.rate} looped frames a second · ${storm.dropped} dropped</dd></div>` : nothing}
			${tree === null ? nothing : html`<div><dt>Spanning tree</dt><dd>${tree}</dd></div>`}</dl>
			<h3>Ports</h3><table class="dt-ports" aria-label=${`Ports on ${name}`}><thead><tr><th>Port</th><th>Machine</th><th>Link</th>${vlans ? html`<th>VLAN</th>` : nothing}${conditions ? html`<th>Conditions</th>` : nothing}${steered ? html`<th>Spanning tree</th>` : nothing}<th><span class="visually-hidden">Cable action</span></th></tr></thead>
			<tbody>${ports.map((p) => {
				const m = p.machine,
					cable = p.cable,
					line = m?.label ?? cable?.label;
				return html`<tr><th scope="row">${p.port}</th>
				<td>${m ? html`<button data-hue=${m.hue} class="dt-peer" title=${`Configure ${m.name}`} @click=${() => desk.inspect({ kind: "machine", name: m.name })}>${m.label}</button>` : cable ? html`<button class="dt-peer" title=${`Inspect ${cable.to.switch}`} @click=${() => desk.inspect({ kind: "switch", name: cable.to.switch })}>${farEnd(cable)}</button>` : "Available"}</td>
				<td data-state=${p.state}>${line ? [p.state, treeWord(p.tree)].filter(Boolean).join(" · ") : "—"}</td>
				${vlans ? html`<td>${p.vlan?.text ?? (line ? "vlan 1" : "—")}</td>` : nothing}
				${conditions ? html`<td>${cableText(p)}</td>` : nothing}
				${steered ? html`<td>${treeText(p)}</td>` : nothing}
				<td>${line ? html`<button class="dt-primary" ?disabled=${!p.actionLabel} title=${p.actionLabel ?? nothing} @click=${() => desk.run(`link ${p.state === "cut" ? "up" : "down"} ${line}`)}>${p.state === "cut" ? "Reconnect" : "Cut cable"}</button>${cable ? html` <button class="dt-primary" title=${`Remove the cable to ${farEnd(cable)}`} @click=${() => desk.run(`uncable ${cable.label}`)}>Remove</button>` : nothing}` : html`<button class="dt-primary" @click=${() => desk.patch("", `${name}:${p.port}`)}>Patch</button>`}</td></tr>`;
			})}</tbody></table>
			<unlab-mac-table .switch=${name}></unlab-mac-table></div>`;
	}
}

customElements.define("unlab-switch-details", UnlabSwitchDetails);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-switch-details": UnlabSwitchDetails;
	}
}
