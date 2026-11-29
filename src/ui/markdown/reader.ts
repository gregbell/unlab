import { html, nothing, type PropertyValues } from "lit";
import { UnlabElement } from "../base/index.ts";
import { type ParsedMarkdown, parseMarkdown } from "./markdown.ts";
import "./markdown.css";
import "./reader.css";

export interface BookPage {
	href: string;
	title: string;
	markdown: string;
	source?: { path: string; href: string; label: string };
}

export interface Book {
	pages: ReadonlyMap<string, BookPage>;
	chapters: readonly BookPage[];
	initial: BookPage;
	index?: BookPage;
	resolveLink?(href: string, page: BookPage): string;
}

class DocumentReader extends UnlabElement {
	static override properties = { book: { attribute: false } };
	declare book: Book;
	#page?: BookPage;
	#parsed?: ParsedMarkdown;
	#heading = "";
	#position = -1;
	#frame = 0;

	protected override willUpdate(changed: PropertyValues<this>) {
		if (changed.has("book")) {
			this.#page = this.book?.initial;
			this.#parsed = undefined;
			this.#heading = "";
		}
		if (this.#page && !this.#parsed) {
			this.#parsed = parseMarkdown(this.#page.markdown);
			for (const link of this.#parsed.body.querySelectorAll<HTMLAnchorElement>("a[href]")) {
				const href = link.getAttribute("href") ?? "";
				link.href = this.book.resolveLink?.(href, this.#page) ?? new URL(href, this.#page.href).href;
				link.target = "_blank";
				link.rel = "noopener noreferrer";
			}
		}
	}

	#link(page: BookPage, title: string, heading = "", current = false) {
		const href = page.href + (heading ? `#${encodeURIComponent(heading)}` : "");
		return html`<a href=${href} target="_blank" rel="noopener noreferrer"
			aria-current=${current ? "location" : nothing}>${title}</a>`;
	}

	#follow(event: MouseEvent) {
		if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
		const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
		if (!(anchor instanceof HTMLAnchorElement)) return;
		const url = new URL(anchor.href);
		const fragment = url.hash.slice(1);
		url.hash = "";
		const page = this.book.pages.get(url.href);
		if (!page) return;
		event.preventDefault();
		void this.#navigate(page, decodeURIComponent(fragment));
	}

	async #navigate(page: BookPage, heading: string) {
		if (page !== this.#page) {
			this.#page = page;
			this.#parsed = undefined;
		}
		this.#heading = heading;
		this.requestUpdate();
		await this.updateComplete;
		const article = this.querySelector<HTMLElement>(".reader-article");
		if (!article) return;
		const target = heading ? article.querySelector<HTMLElement>(`[data-heading="${CSS.escape(heading)}"]`) : null;
		article.scrollTop = target
			? article.scrollTop + target.getBoundingClientRect().top - article.getBoundingClientRect().top - 24
			: 0;
		this.#position = article.scrollTop;
		const focus = target ?? article.querySelector("h1") ?? article;
		focus.tabIndex = -1;
		focus.focus({ preventScroll: true });
	}

	#scroll(event: Event) {
		const article = event.currentTarget;
		if (!(article instanceof HTMLElement)) return;
		cancelAnimationFrame(this.#frame);
		this.#frame = requestAnimationFrame(() => {
			if (article.scrollTop === this.#position) return;
			this.#position = article.scrollTop;
			const top = article.getBoundingClientRect().top + 40;
			let heading = "";
			for (const node of article.querySelectorAll<HTMLElement>("[data-heading]")) {
				if (node.getBoundingClientRect().top > top) break;
				heading = node.dataset.heading ?? "";
			}
			if (heading !== this.#heading) {
				this.#heading = heading;
				this.requestUpdate();
			}
		});
	}

	override disconnectedCallback() {
		super.disconnectedCallback();
		cancelAnimationFrame(this.#frame);
	}

	override render() {
		const page = this.#page;
		if (!page || !this.#parsed) return nothing;
		const { headings, body } = this.#parsed;
		const activeIndex = headings.findIndex((h) => h.id === this.#heading);
		const subject = headings.slice(0, activeIndex + 1).findLast((h) => h.level === 2)?.id;
		const subjects = headings.filter((h) => h.level === 2);
		const outline = headings.filter((h) => h.level > 1);
		return html`<div class="reader-layout" @click=${this.#follow}>
			<div class="reader-navigation">
				<label>Chapter<select @change=${(event: Event) => {
					if (!(event.target instanceof HTMLSelectElement)) return;
					const next = this.book.pages.get(event.target.value);
					if (next) void this.#navigate(next, "");
				}}>
					${this.book.chapters.map((chapter) => html`<option value=${chapter.href} .selected=${chapter === page}>${chapter.title}</option>`)}
					${this.book.index ? html`<option value=${this.book.index.href} .selected=${this.book.index === page}>Index</option>` : nothing}
					${!this.book.chapters.includes(page) && this.book.index !== page ? html`<option selected value=${page.href}>${page.title}</option>` : nothing}
				</select></label>
				<label>On this page<select @change=${(event: Event) => {
					if (event.target instanceof HTMLSelectElement) void this.#navigate(page, event.target.value);
				}}>
					<option value="" .selected=${activeIndex < 1}>Chapter start</option>
					${outline.map((h) => html`<option value=${h.id} .selected=${this.#heading === h.id}>${h.title}</option>`)}
				</select></label>
			</div>
			<nav class="reader-chapters" aria-label="Chapters">
				<h2 class="reader-label">Chapters</h2>
				<ul role="list">${this.book.chapters.map(
					(chapter) => html`<li>
					${this.#link(chapter, chapter.title, "", chapter === page && !subject)}
					${
						chapter === page
							? html`<ul class="reader-subjects" role="list">${subjects.map(
									(h) => html`<li>${this.#link(page, h.title, h.id, subject === h.id)}</li>`,
								)}</ul>`
							: nothing
					}
				</li>`,
				)}</ul>
				${this.book.index ? html`<div class="reader-index">${this.#link(this.book.index, "Index", "", page === this.book.index)}</div>` : nothing}
			</nav>
			<article class="reader-article" aria-label=${page.title} tabindex="-1" @scroll=${this.#scroll}>
				<div class="markdown-content">${body}</div>
			</article>
			<aside class="reader-outline">
				<nav aria-label="On this page"><h2 class="reader-label">On this page</h2>
					<ul role="list">${outline.map(
						(h) => html`<li class=${h.level > 2 ? "reader-nested" : ""}>
						${this.#link(page, h.title, h.id, this.#heading === h.id)}
					</li>`,
					)}</ul>
				</nav>
				${
					page.source
						? html`<section class="reader-source" aria-label="Source"><h2 class="reader-label">Source</h2>
					<p>${page.source.path}</p>
					<a href=${page.source.href} target="_blank" rel="noopener noreferrer">${page.source.label}</a>
				</section>`
						: nothing
				}
			</aside>
		</div>`;
	}
}
customElements.define("unlab-document-reader", DocumentReader);
declare global {
	interface HTMLElementTagNameMap {
		"unlab-document-reader": DocumentReader;
	}
}
