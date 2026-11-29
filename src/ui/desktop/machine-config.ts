import { html, nothing, type TemplateResult } from "lit";
import { ACCEPTS, disksOf, type MachineName, nicPortsOf, selectPorts, treeWord } from "../../model/index.ts";
import { addressStr } from "../../net/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import type { DesktopActions } from "./actions.ts";
import { actionsButton, terminalButton } from "./parts.ts";
import "../share-ssh/share-ssh.ts";

/** A machine's Configuration window: what it was given, where each NIC is plugged, and its SSH share. */
export class UnlabMachineConfig extends UnlabElement {
	static override properties = {
		machine: { attribute: false },
		desk: { attribute: false },
		actionsOpen: { attribute: false },
	};
	declare machine: MachineName;
	declare desk: DesktopActions;
	/** Its actions are open from its More actions button. */
	declare actionsOpen: boolean;

	constructor() {
		super();
		// The machine, its peers for Ping, and the ports its NICs are in.
		for (const slice of ["machines", "rail", "switches", "switchCables", "portVlans", "trees", "portCosts"] as const)
			new Select(this, (s) => s[slice]);
	}

	override render(): TemplateResult | typeof nothing {
		const lab = this.app.store.state;
		const m = lab.machines[this.machine];
		if (!m) return nothing;
		const ping = this.desk.ping(m);
		const ports = nicPortsOf(m.life),
			accepts = ACCEPTS[m.life.phase];
		return html`<div class="dt-config" data-hue=${m.hue}><div class="dt-config-tools"><strong>${m.name} · ${m.life.phase}</strong>${terminalButton(m.name, this.desk)}${actionsButton({ kind: "machine", name: m.name }, this.actionsOpen, this.desk)}</div>
		${m.life.phase === "failed" ? html`<p class="dt-boot-error">${m.life.reason}</p>` : nothing}
		<h3>Compute</h3><dl><div><dt>Guest image</dt><dd>${m.spec.image}</dd></div><div><dt>Virtual CPUs</dt><dd>${m.spec.cpus ?? 1}</dd></div><div><dt>Memory</dt><dd>${m.spec.memMiB} MiB</dd></div></dl>
		<h3>Storage</h3><dl>${disksOf(m.spec).map((d, i) => html`<div><dt>${i === 0 ? "Root" : "Data"} · ${d.device}</dt><dd>${d.gib} GiB</dd></div>`)}</dl>
		<div class="dt-config-network"><h3>Network</h3><button class="dt-primary" ?disabled=${ping.disabled} @click=${ping.run}>${ping.label}</button></div><dl><div><dt>Package gateway</dt><dd>${m.spec.gateway ? "Enabled" : "Disabled"}</dd></div></dl>
		${m.spec.nics.map((nic, i) => {
			const port = ports[i],
				held = port && selectPorts(port.switch)(lab).find((p) => p.port === port.port);
			return html`<div class="dt-link"><span>eth${i}<small>${nic.address ? addressStr(nic.address) : "No address"}</small></span><span>${port ? `${port.switch}:${port.port}` : "Unplugged"}<small>${[held?.state, treeWord(held?.tree), held?.vlan?.text, held?.conditions].filter(Boolean).join(" · ")}</small></span><button ?disabled=${!accepts.cables} @click=${() => this.desk.patch(`${m.name}:eth${i}`)}>Patch</button></div>`;
		})}<unlab-share-ssh .machine=${m.name}></unlab-share-ssh></div>`;
	}
}

customElements.define("unlab-machine-config", UnlabMachineConfig);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-machine-config": UnlabMachineConfig;
	}
}
