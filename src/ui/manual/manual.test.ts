import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked, type Token, type Tokens } from "marked";
import { describe, expect, it } from "vitest";
import { VERBS } from "../../commands/index.ts";
import { headingSlug } from "../markdown/markdown.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MANUAL = join(ROOT, "docs/manual");
const marked = new Marked({ gfm: true });

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** A heading's text as the page shows it: its Markdown rendered, and the tags taken off. */
const shown = (heading: Tokens.Heading): string =>
	marked
		.parseInline(heading.text, { async: false })
		.replace(/<[^>]*>/g, "")
		.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name] ?? "")
		.trim();

interface Page {
	readonly name: string;
	readonly path: string;
	readonly anchors: ReadonlySet<string>;
	readonly headings: readonly string[];
	readonly links: readonly string[];
}

function read(name: string): Page {
	const path = join(MANUAL, name);
	const tokens = marked.lexer(readFileSync(path, "utf8"));
	const anchors = new Set<string>();
	const headings: string[] = [];
	const links: string[] = [];
	marked.walkTokens(tokens, (token: Token) => {
		if (token.type === "heading") {
			const text = shown(token as Tokens.Heading);
			const base = headingSlug(text);
			let id = base;
			for (let count = 1; anchors.has(id); count++) id = `${base}-${count}`;
			anchors.add(id);
			headings.push(text);
		}
		if (token.type === "link") links.push((token as Tokens.Link).href);
	});
	return { name, path, anchors, headings, links };
}

const pages = new Map(
	readdirSync(MANUAL)
		.filter((name) => name.endsWith(".md"))
		.map((name) => [name, read(name)]),
);

/** What a link in the Manual reaches for that is not there. */
function broken(page: Page, href: string): string | null {
	if (/^[a-z]+:/i.test(href)) return null;
	const [file = "", anchor] = href.split("#");
	const target = file === "" ? page.path : join(dirname(page.path), decodeURI(file));
	if (!existsSync(target)) return `${relative(ROOT, target)} is not there`;
	if (anchor === undefined) return null;
	const linked = pages.get(relative(MANUAL, target));
	if (!linked) return `${relative(ROOT, target)} is not a Manual page, so it has no #${anchor} to check`;
	return linked.anchors.has(anchor) ? null : `${linked.name} has no heading #${anchor}`;
}

describe("the Manual", () => {
	it("links only to pages, files and headings that are there", () => {
		const faults = [...pages.values()].flatMap((page) =>
			page.links.flatMap((href) => {
				const fault = broken(page, href);
				return fault === null ? [] : [`${page.name}: (${href}) ${fault}`];
			}),
		);
		expect(faults).toEqual([]);
	});

	it("has a command entry for every verb, and none for a verb there is not", () => {
		const entries = [...pages.values()].flatMap(({ headings }) =>
			headings.flatMap((text) => /^(\S+): /.exec(text)?.[1] ?? []),
		);
		const verbs = VERBS.map(({ name }) => name);
		expect(verbs.filter((verb) => !entries.includes(verb))).toEqual([]);
		expect(entries.filter((entry) => !verbs.includes(entry))).toEqual([]);
	});
});
