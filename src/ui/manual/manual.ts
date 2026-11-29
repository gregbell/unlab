import { html } from "lit";
import { UnlabElement } from "../base/index.ts";
import { manualBook } from "./book.ts";
import "../markdown/reader.ts";

export class UnlabManual extends UnlabElement {
	async navigate(chapter: string, anchor: string) {
		await this.updateComplete;
		const page = [...manualBook.pages.values()].find(({ href }) => href.endsWith(`/${chapter}.md`));
		if (page) await this.querySelector("unlab-document-reader")?.navigate(page, anchor);
	}
	override render() {
		return html`<unlab-document-reader .book=${manualBook}></unlab-document-reader>`;
	}
}
customElements.define("unlab-manual", UnlabManual);
declare global {
	interface HTMLElementTagNameMap {
		"unlab-manual": UnlabManual;
	}
}
