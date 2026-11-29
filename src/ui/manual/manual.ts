import { html } from "lit";
import { UnlabElement } from "../base/index.ts";
import { manualBook } from "./book.ts";
import "../markdown/reader.ts";

export class UnlabManual extends UnlabElement {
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
