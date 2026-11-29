import { html, type TemplateResult } from "lit";
import { machineList, memoryGiven } from "../../model/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import { icon } from "./icons.ts";

const SAMPLES = 18;

/**
 * The top bar's figures: how many machines are ready, what they are given,
 * and how many frames the switches take each second, sampled once a second.
 */
export class UnlabStatusBar extends UnlabElement {
	#rates = Array<number>(SAMPLES).fill(0);
	#frames = 0;
	#sampledAt = 0;
	#clock = 0;

	constructor() {
		super();
		new Select(this, (s) => s.machines);
		new Select(this, (s) => s.rail);
	}

	override connectedCallback(): void {
		super.connectedCallback();
		this.#frames = this.app.capture.counters.in;
		this.#sampledAt = performance.now();
		this.#clock = window.setInterval(() => {
			const frames = this.app.capture.counters.in,
				at = performance.now();
			const rate = Math.max(0, Math.round(((frames - this.#frames) * 1000) / (at - this.#sampledAt)));
			this.#rates = [...this.#rates.slice(1), rate];
			this.#frames = frames;
			this.#sampledAt = at;
			this.requestUpdate();
		}, 1000);
	}

	override disconnectedCallback(): void {
		clearInterval(this.#clock);
		super.disconnectedCallback();
	}

	override render(): TemplateResult {
		const ms = machineList(this.app.store.state),
			ready = ms.filter((m) => m.life.phase === "ready").length,
			cpus = ms.reduce((sum, m) => sum + (m.spec.cpus ?? 1), 0);
		const peak = Math.max(1, ...this.#rates),
			points = this.#rates.map((n, i) => `${i * 2.4},${17 - (14 * n) / peak}`).join(" ");
		return html`<div class="dt-status" aria-label="Lab status"><span title=${`${ready} of ${ms.length} machines ready`}><i class="dt-led" data-ready=${ready === ms.length && ready > 0}></i>${ms.length} machines</span><span title="Virtual CPUs configured across all machines">${icon("cpu")}${cpus} vCPU</span><span title="Memory given to the machines that are running">${icon("memory")}${memoryGiven(ms)} MiB</span><span title="Frames received by lab switches per second">${icon("network")}${this.#rates.at(-1)} pkt/s<svg class="dt-spark" viewBox="0 0 42 20" aria-hidden="true"><polyline points=${points}></polyline></svg></span></div>`;
	}
}

customElements.define("unlab-status-bar", UnlabStatusBar);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-status-bar": UnlabStatusBar;
	}
}
