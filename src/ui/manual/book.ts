import { REPO_URL } from "../links.ts";
import { parseMarkdown } from "../markdown/markdown.ts";
import type { Book, BookPage } from "../markdown/reader.ts";

const directory = "docs/manual/";
const base = `${REPO_URL}/blob/main/${directory}`;
const sources = import.meta.glob<string>("../../../docs/manual/*.md", {
	query: "?raw",
	import: "default",
	eager: true,
});
const pages = new Map<string, BookPage>();

for (const [file, markdown] of Object.entries(sources)) {
	const name = file.slice(file.lastIndexOf("/") + 1);
	const href = base + name;
	pages.set(href, {
		href,
		markdown,
		title: /^# (.+)$/m.exec(markdown)?.[1] ?? name,
		source: { path: directory + name, href: `${REPO_URL}/edit/main/${directory}${name}`, label: "Edit on GitHub" },
	});
}

function page(name: string): BookPage {
	const found = pages.get(base + name);
	if (!found) throw new Error(`Missing Manual page: ${name}`);
	return found;
}

const contents = parseMarkdown(page("README.md").markdown).body;
const chapterList = contents.querySelector('[data-heading="chapters"] + ul');
const chapters = Array.from(chapterList?.querySelectorAll("li > a:first-child") ?? [], (link) =>
	page(link.getAttribute("href") ?? ""),
);
if (!chapters.length) throw new Error("The Manual contents must list its chapters");

export const manualBook: Book = {
	pages,
	chapters,
	initial: chapters[0],
	index: page("index-of-terms.md"),
	resolveLink(href, current) {
		const url = new URL(href, current.href);
		if (url.href.startsWith(`${REPO_URL}/blob/main/`) && url.pathname.endsWith("/")) {
			url.pathname = url.pathname.replace("/blob/", "/tree/");
		}
		return url.href;
	},
};
