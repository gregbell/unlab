import { rawUrl } from "../exercise/format.ts";
import { blocks } from "./source.ts";

const prefix = "unlab.notebook.v1.";
const limit = 2 * 1024 * 1024;
export function newDraft(source = "", origin = "") {
	return { version: 1, id: String(crypto.randomUUID()), source, origin, revision: 0, modified: Date.now() };
}
export type Draft = ReturnType<typeof newDraft>;
export function readDraft(id: string): Draft {
	const raw = localStorage.getItem(prefix + id);
	if (!raw) throw new Error("Draft not found in this browser. Open another draft or a Markdown file.");
	const value = JSON.parse(raw);
	if (
		value?.version !== 1 ||
		value.id !== id ||
		typeof value.source !== "string" ||
		typeof value.origin !== "string" ||
		!Number.isSafeInteger(value.revision)
	)
		throw new Error("Unsupported draft format. The original record has been left intact.");
	return value;
}
export function drafts() {
	return Object.keys(localStorage)
		.filter((k) => k.startsWith(prefix))
		.flatMap((k) => {
			try {
				return [readDraft(k.slice(prefix.length))];
			} catch {
				return [];
			}
		})
		.sort((a, b) => b.modified - a.modified);
}
/** The text of the first level-1 heading written with `#`. A `#` line in a code block is not one. */
export function title(source: string) {
	for (const token of blocks(source.replace(/^\ufeff/, "")))
		if (token.type === "heading" && token.depth === 1 && token.raw.trimStart().startsWith("#"))
			return token.text.trim() || "Untitled";
	return "Untitled";
}
export async function saveDraft(draft: Draft) {
	return navigator.locks.request(prefix + draft.id, () => {
		const conflict = draft.revision && readDraft(draft.id).revision !== draft.revision;
		const next = {
			...draft,
			id: conflict ? crypto.randomUUID() : draft.id,
			revision: draft.revision + 1,
			modified: Date.now(),
		};
		localStorage.setItem(prefix + next.id, JSON.stringify(next));
		return next;
	});
}
export async function openFile(file: Blob, origin: string) {
	if (file.size > limit) throw new Error("Choose a Markdown file under 2 MiB.");
	const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
	return newDraft(source, origin);
}
export async function openUrl(href: string, signal: AbortSignal) {
	const url = rawUrl(href);
	if (url.protocol !== "https:") throw new Error("Use an HTTPS URL without credentials.");
	const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
	if (!response.ok || new URL(response.url).protocol !== "https:" || !response.body)
		throw new Error("Cannot read this HTTPS file. Try opening a local copy.");
	const reader = response.body.getReader();
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > limit) {
			await reader.cancel();
			throw new Error("The document exceeds 2 MiB.");
		}
		chunks.push(new Uint8Array(value));
	}
	return openFile(new Blob(chunks), response.url);
}
