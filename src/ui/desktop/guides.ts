import { html, type TemplateResult } from "lit";
import { selectCliSegment } from "../../model/index.ts";
import { Select, UnlabElement } from "../base/index.ts";
import { AUTHOR_URL, LIVE_LAB_URL, REPO_URL, X_ACCOUNT, X_URL } from "../links.ts";
import { CLI_COMMAND, cliGuidance } from "./cli-guidance.ts";
import { launcherMark } from "./icons.ts";
import "../whats-new/whats-new.ts";

/** SSH access: how to connect over SSH from this computer, and whether the CLI is linked now. */
export class UnlabSshGuide extends UnlabElement {
	readonly #cli = new Select(this, (s) => s.cli);
	/** Its text names whether an agent works through the CLI, which goes idle as the clock moves on. */
	readonly #segment = new Select(this, selectCliSegment);
	/** The machine the guide shows ssh to. */
	readonly #ready = new Select(this, (s) => s.rail.find((name) => s.machines[name]?.life.phase === "ready"));

	override render(): TemplateResult {
		const cli = this.#cli.value,
			machine = this.#ready.value;
		const command = location.origin === LIVE_LAB_URL ? CLI_COMMAND : `${CLI_COMMAND} --origin ${location.origin}`;
		return html`<article class="dt-guide"><div class="dt-guide-status"><b>${this.#segment.value.text}</b><button class="button" @click=${() => this.app.link.set(cli.kind === "off")}>${cli.kind === "off" ? "Turn link on" : "Turn link off"}</button></div>
		<h3>On your computer</h3><p>${cliGuidance(cli)}</p><pre><code>${command}</code></pre>
		<h3>At the unlab&gt; prompt</h3>${machine ? html`<p>Open a shell in ${machine}.</p><pre><code>ssh ${machine}</code></pre>` : html`<p>Boot a machine in Rack Manager, then use its name here.</p>`}
		<p class="dt-guide-note">Keep the tab and CLI open during your session. You’ll need Node.js 22.12 or later and OpenSSH on Linux or macOS.</p>
		<a href=${`${REPO_URL}#reach-the-lab-from-your-terminal`} target="_blank" rel="noopener noreferrer">SSH setup, file transfers and troubleshooting ↗</a></article>`;
	}
}

customElements.define("unlab-ssh-guide", UnlabSshGuide);

declare global {
	interface HTMLElementTagNameMap {
		"unlab-ssh-guide": UnlabSshGuide;
	}
}

export const about = html`<article class="dt-guide"><div class="dt-about-brand">${launcherMark}<h2>unLAB</h2></div>
		<p>A Linux network lab in your browser. Boot guests, wire them to virtual switches, and watch the packets move between them.</p>
		<p>Built by <a href=${AUTHOR_URL} target="_blank" rel="noopener noreferrer">Greg Bell</a> with <a href="https://unkernel.dev/" target="_blank" rel="noopener noreferrer">unkernel</a>, the WebAssembly Linux runtime by Pooya Parsa and contributors.</p>
		<div class="dt-about-links"><a href=${REPO_URL} target="_blank" rel="noopener noreferrer">Source on GitHub ↗</a><a href=${X_URL} target="_blank" rel="noopener noreferrer">${X_ACCOUNT} on X ↗</a></div>
		<unlab-whats-new></unlab-whats-new></article>`;
