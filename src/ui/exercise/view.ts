import { html, nothing, type PropertyValues } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { UnlabElement } from "../base/index.ts";
import "../markdown/markdown.css";
import "../markdown/reader.css";
import "./view.css";
import {
	type ExerciseBlock,
	type ExerciseCheck,
	type ExerciseCommand,
	type ExerciseDocument,
	type ExerciseStep,
	exerciseLink,
} from "./format.ts";

type Lifecycle = "setup" | "teardown";
export interface ExerciseActions {
	openExercise(url: string, signal: AbortSignal): Promise<void>;
	openManual(chapter: string, anchor: string): void;
	runBlock(kind: Lifecycle, commands: string, signal?: AbortSignal): Promise<void>;
	runCheck(check: ExerciseCheck, signal?: AbortSignal): Promise<{ passed: boolean; detail?: string }>;
}

type Activity = { kind: Lifecycle; code: string } | { kind: "check"; check: ExerciseCheck };
type Result = { passed: boolean; detail?: string };

function checksOf(step: ExerciseStep) {
	return step.blocks.flatMap((block) => (block.kind === "check" ? [block.check] : []));
}

function commandView(command: ExerciseCommand) {
	return html`<div class="exercise-command">
		<span>${command.kind === "sh" ? command.machine : "command bar"}</span>
		<pre><code>${command.code}</code></pre>
	</div>`;
}

function activityKey(action: Activity) {
	return action.kind === "check" ? `check:${action.check.id}` : action.kind;
}

export class UnlabExercise extends UnlabElement {
	static override properties = { exercise: { attribute: false }, actions: { attribute: false } };
	declare exercise: ExerciseDocument;
	declare actions: ExerciseActions;
	#results = new Map<string, Result>();
	#checksApproved = false;
	#pending?: Activity;
	#busy?: Activity;
	#session = new AbortController();
	#navigationError = "";
	#reading = "";
	#position = -1;

	protected override willUpdate(changed: PropertyValues<this>) {
		if (!changed.has("exercise")) return;
		this.#session.abort();
		this.#session = new AbortController();
		this.#results.clear();
		this.#checksApproved = false;
		this.#pending = undefined;
		this.#busy = undefined;
		this.#navigationError = "";
		this.#reading = "";
		this.#position = -1;
	}

	protected override updated(changed: PropertyValues<this>) {
		if (changed.has("exercise") && this.exercise) this.#goTo(new URL(this.exercise.source).hash);
	}

	override disconnectedCallback() {
		super.disconnectedCallback();
		queueMicrotask(() => {
			if (!this.isConnected) this.#session.abort();
		});
	}

	#complete(step: ExerciseStep) {
		const checks = checksOf(step);
		return checks.length > 0 && checks.every((check) => this.#results.get(`check:${check.id}`)?.passed);
	}

	#goTo(hash: string) {
		if (!hash) return;
		let id = hash.slice(1);
		try {
			id = decodeURIComponent(id);
		} catch {
			/* A literal percent sign is a valid heading character. */
		}
		const target = this.querySelector<HTMLElement>(`[data-heading="${CSS.escape(id)}"]`);
		if (!target) return;
		for (
			let section = target.closest("details");
			section;
			section = section.parentElement?.closest("details") ?? null
		) {
			section.open = true;
		}
		target.tabIndex = -1;
		target.focus({ preventScroll: true });
		const article = target.closest("article");
		if (!article) return;
		article.scrollTop += target.getBoundingClientRect().top - article.getBoundingClientRect().top - 24;
		this.#position = article.scrollTop;
		this.#setReading(target.closest<HTMLElement>(".exercise-step")?.dataset.step ?? id);
	}

	#setReading(heading: string) {
		if (heading === this.#reading) return;
		this.#reading = heading;
		this.requestUpdate();
	}

	#scroll(event: Event) {
		const article = event.currentTarget;
		if (!(article instanceof HTMLElement) || article.scrollTop === this.#position) return;
		this.#position = article.scrollTop;
		const atEnd = article.scrollTop + article.clientHeight >= article.scrollHeight - 1;
		const top = article.getBoundingClientRect().top + 40;
		let heading = "";
		for (const node of article.querySelectorAll<HTMLElement>(
			".exercise-step > h2, .exercise-lifecycle > summary[data-heading]",
		)) {
			if (!atEnd && node.getBoundingClientRect().top > top) break;
			heading = node.dataset.heading ?? "";
		}
		this.#setReading(heading);
	}

	async #follow(event: MouseEvent) {
		if (event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
			return;
		const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
		if (!(anchor instanceof HTMLAnchorElement) || anchor.classList.contains("exercise-source")) return;
		const href = anchor.getAttribute("href");
		if (!href) return;
		const link = exerciseLink(href, this.exercise.source);
		if (link.kind === "external") return;
		event.preventDefault();
		if (link.kind === "manual") this.actions.openManual(link.chapter, link.anchor);
		if (link.kind === "anchor") this.#goTo(link.href);
		if (link.kind === "exercise") {
			const doc = this.exercise;
			try {
				await this.actions.openExercise(link.href, this.#session.signal);
			} catch (error) {
				if (this.exercise === doc && !this.#session.signal.aborted) {
					this.#navigationError = String(error);
					this.requestUpdate();
				}
			}
		}
	}

	#start(action: Activity) {
		if (this.#busy || this.#pending) return;
		if (action.kind === "check" && (this.exercise.trusted || this.#checksApproved)) {
			void this.#run(action);
		} else {
			this.#pending = action;
			this.requestUpdate();
		}
	}

	async #run(action: Activity) {
		if (this.#busy) return;
		const signal = this.#session.signal;
		const key = activityKey(action);
		this.#pending = undefined;
		this.#busy = action;
		this.requestUpdate();
		try {
			let result: Result;
			if (action.kind === "check") {
				this.#checksApproved = true;
				result = await this.actions.runCheck(action.check, signal);
			} else {
				await this.actions.runBlock(action.kind, action.code, signal);
				result = { passed: true };
			}
			if (!signal.aborted) this.#results.set(key, result);
		} catch (error) {
			if (!signal.aborted)
				this.#results.set(key, { passed: false, detail: error instanceof Error ? error.message : String(error) });
		} finally {
			if (!signal.aborted) {
				this.#busy = undefined;
				this.requestUpdate();
			}
		}
	}

	#confirm(action: Activity) {
		if (!this.#pending || activityKey(this.#pending) !== activityKey(action)) return nothing;
		const checks = action.kind === "check";
		return html`<div class="exercise-confirm" role="group" aria-label="Confirm commands">
			<p>${checks ? `Allow these checks from ${this.exercise.source} for this exercise?` : "Run the commands shown above?"}</p>
			${checks ? this.exercise.steps.flatMap(checksOf).map((check) => (check.command ? commandView(check.command) : nothing)) : nothing}
			<button class="button md" @click=${() => void this.#run(action)}>${checks ? "Allow checks and check now" : `Confirm ${action.kind}`}</button>
			<button class="button md" @click=${() => {
				this.#pending = undefined;
				this.requestUpdate();
			}}>Cancel</button>
		</div>`;
	}

	#check(check: ExerciseCheck) {
		const action: Activity = { kind: "check", check };
		const key = activityKey(action);
		const result = this.#results.get(key);
		const running = this.#busy && activityKey(this.#busy) === key;
		const state = running ? "Checking…" : result?.passed ? "Passed" : result ? "Not yet" : "Not checked";
		return html`<div class="exercise-check">
			<details><summary><span aria-hidden="true">${result?.passed ? "✓" : result ? "×" : "○"}</span> ${check.labelHtml ? unsafeHTML(check.labelHtml) : check.text}
				<span class="exercise-state">${state}</span></summary>
				${check.command ? commandView(check.command) : nothing}
				${check.expect !== undefined ? html`<div class="exercise-command"><span>Expected output</span><pre><code>${check.expect}</code></pre></div>` : nothing}
			</details>
			${
				check.command
					? html`<button class="button" ?disabled=${!!this.#busy || !!this.#pending} aria-label=${`Check: ${check.text}`} @click=${() => this.#start(action)}>Check</button>`
					: html`<label><input type="checkbox" aria-label=${`Mark as passed: ${check.text}`} .checked=${!!result?.passed} @change=${(
							event: Event,
						) => {
							if (!(event.target instanceof HTMLInputElement)) return;
							if (event.target.checked) this.#results.set(key, { passed: true });
							else this.#results.delete(key);
							this.requestUpdate();
						}}> Mark as passed</label>`
			}
			${result?.detail ? html`<pre class="exercise-feedback" role="status">${result.detail}</pre>` : nothing}
			${this.#confirm(action)}
		</div>`;
	}

	#block(block: ExerciseBlock) {
		switch (block.kind) {
			case "command":
				return commandView(block.command);
			case "check":
				return this.#check(block.check);
			case "markdown":
				return html`<div class="exercise-prose">${unsafeHTML(block.html)}</div>`;
		}
	}

	#lifecycle(kind: Lifecycle, code: string, title: string, blocks: ExerciseBlock[] = [], headingId?: string) {
		const action: Activity = { kind, code };
		const result = this.#results.get(kind);
		const label = kind === "setup" ? "Run setup" : "Put the lab back";
		return html`<details class="exercise-lifecycle"><summary data-heading=${headingId ?? nothing}>${headingId === undefined ? html`<span>${title}</span>` : html`<h2>${title}</h2>`}
			<span class="exercise-state">${this.#busy?.kind === kind ? "Running…" : result?.passed ? "Complete" : result ? "Failed" : "Ready"}</span>
		</summary><div class="exercise-section">
			${blocks.map((block) => this.#block(block))}
			${commandView({ kind: "lab", code })}
			${result?.passed ? nothing : html`<button class="button md" ?disabled=${!!this.#busy || !!this.#pending} @click=${() => this.#start(action)}>${label}</button>`}
			${this.#confirm(action)}
			${result?.detail ? html`<pre role="status">${result.detail}</pre>` : nothing}
		</div></details>`;
	}

	override render() {
		const doc = this.exercise;
		if (!doc) return nothing;
		const sections = doc.teardown ? [...doc.steps, doc.teardown] : doc.steps;
		const counted = doc.steps.filter((step) => checksOf(step).length);
		const current = counted.find((step) => !this.#complete(step));
		const passed = counted.filter((step) => this.#complete(step)).length;
		return keyed(
			doc,
			html`<div class="exercise-layout" @click=${this.#follow}>
			<nav ?hidden=${!sections.length && !doc.manualLinks.length} class="reader-chapters" aria-label="Exercise navigation">
				${counted.length ? html`<p role="status">${passed} of ${counted.length} steps complete</p><progress max=${counted.length} value=${passed} aria-label="Steps complete"></progress>` : nothing}
				${
					sections.length
						? html`<h2 class="reader-label">Steps</h2><ol role="list">${sections.map(
								(
									step,
								) => html`<li><button aria-current=${this.#reading === step.id ? "location" : nothing} @click=${() => this.#goTo(`#${encodeURIComponent(step.id)}`)}>
					${step === doc.teardown || checksOf(step).length ? html`<span class="exercise-nav-icon" aria-hidden="true">${step === doc.teardown ? "↶" : this.#complete(step) ? "✓" : step === current ? "◌" : "○"}</span>` : nothing} ${step.title}</button></li>`,
							)}</ol>`
						: nothing
				}
				${doc.manualLinks.length ? html`<h2 class="reader-label">From the Manual</h2><ul role="list">${doc.manualLinks.map((link) => html`<li><button @click=${() => this.actions.openManual(link.chapter, link.anchor)}>${link.text}</button></li>`)}</ul>` : nothing}
			</nav>
			<article class="reader-article" @scroll=${this.#scroll} aria-label=${doc.title}><div class="markdown-content">
				${doc.level || doc.minutes !== undefined ? html`<p class="exercise-meta">${[doc.level, doc.minutes === undefined ? undefined : `${doc.minutes} min`].filter(Boolean).join(" · ")}</p>` : nothing}
				<h1>${doc.title}</h1>
				${doc.intro.map((block) => this.#block(block))}
				${doc.setup === undefined ? nothing : this.#lifecycle("setup", doc.setup, "Setup")}
				${doc.steps.map(
					(
						step,
					) => html`<section class="exercise-step" data-step=${step.id}><h2 data-heading=${step.id}>${step.title}</h2>
					${step.blocks.map((block) => this.#block(block))}</section>`,
				)}
				${doc.teardown ? this.#lifecycle("teardown", doc.teardown.code, doc.teardown.title, doc.teardown.blocks, doc.teardown.id) : nothing}
				${this.#navigationError ? html`<p role="alert">${this.#navigationError}</p>` : nothing}
			</div></article>
			<footer>Source <a class="exercise-source" title=${doc.source} href=${doc.source} target="_blank" rel="noopener noreferrer">${doc.source}</a></footer>
		</div>`,
		);
	}
}

customElements.define("unlab-exercise", UnlabExercise);
declare global {
	interface HTMLElementTagNameMap {
		"unlab-exercise": UnlabExercise;
	}
}
