import { html, type TemplateResult } from "lit";
import { selectPorts } from "../../model/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import type { DesktopActions } from "./actions.ts";

/**
 * What Patch cable shows: a NIC such as `node1:eth0`, and a free port such as
 * `switch0:3` or `none` to unplug. Empty is the first there is. The form
 * writes each choice back here, so the desktop keeps it for the next time.
 */
export interface PatchRequest {
	source: string;
	destination: string;
}

/** Patch cable: plugs a NIC into a free port, or unplugs it. */
export class UnlabPatchForm extends UnlabElement {
	static override properties = {
		request: { attribute: false },
		desk: { attribute: false },
		done: { attribute: false },
	};
	declare request: PatchRequest;
	declare desk: DesktopActions;
	/** Called once the cable is patched. */
	declare done: () => void;

	constructor() {
		super();
		// The NICs there are and the ports that are free.
		for (const slice of ["machines", "rail", "switches", "switchCables"] as const) new Select(this, (s) => s[slice]);
	}

	override render(): TemplateResult {
		const lab = this.app.store.state;
		const nics = lab.rail.flatMap((n) => lab.machines[n]?.spec.nics.map((_, i) => `${n}:eth${i}`) ?? []);
		const dest = lab.switches.flatMap((s) =>
			selectPorts(s)(lab)
				.filter((p) => p.state === "empty")
				.map((p) => `${s}:${p.port}`),
		);
		const { request } = this;
		const source = nics.includes(request.source) ? request.source : nics[0],
			to =
				request.destination === "none" || dest.includes(request.destination)
					? request.destination
					: (dest[0] ?? "none");
		return html`<form class="dt-form" @submit=${async (e: Event) => {
			e.preventDefault();
			if (source && (await this.desk.run(to === "none" ? `unplug ${source}` : `plug ${source} ${to}`))) this.done();
		}}><label>Machine interface<select class="field" @change=${(e: Event) => {
			if (e.target instanceof HTMLSelectElement) {
				request.source = e.target.value;
				this.requestUpdate();
			}
		}}>${nics.map((n) => html`<option .selected=${n === source}>${n}</option>`)}</select></label><label>Destination<select class="field" @change=${(
			e: Event,
		) => {
			if (e.target instanceof HTMLSelectElement) {
				request.destination = e.target.value;
				this.requestUpdate();
			}
		}}>${[...dest, "none"].map((n) => html`<option value=${n} .selected=${n === to}>${n === "none" ? "Unplug" : n}</option>`)}</select></label><button class="button primary" ?disabled=${!source}>${to === "none" ? "Unplug" : "Connect"}</button></form>`;
	}
}

/** Add switch: names a new switch, or leaves the name to the lab. */
export class UnlabSwitchForm extends UnlabElement {
	static override properties = { desk: { attribute: false }, done: { attribute: false } };
	declare desk: DesktopActions;
	/** Called once the switch is there. */
	declare done: () => void;

	override render(): TemplateResult {
		return html`<form class="dt-form" @submit=${async (e: SubmitEvent) => {
			e.preventDefault();
			if (!(e.currentTarget instanceof HTMLFormElement)) return;
			const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
			if (await this.desk.run(`mkswitch ${name}`.trim())) this.done();
		}}><label>Switch name<input class="field" name="name" placeholder="Automatic" autocomplete="off"></label><button class="button primary">Add switch</button></form>`;
	}
}

customElements.define("unlab-patch-form", UnlabPatchForm);
customElements.define("unlab-switch-form", UnlabSwitchForm);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-patch-form": UnlabPatchForm;
		"unlab-switch-form": UnlabSwitchForm;
	}
}
