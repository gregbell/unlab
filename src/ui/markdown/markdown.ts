import DOMPurify from "dompurify";
import { Marked } from "marked";

export interface MarkdownHeading {
	level: number;
	id: string;
	title: string;
}

export interface ParsedMarkdown {
	body: DocumentFragment;
	headings: MarkdownHeading[];
}

const marked = new Marked({ gfm: true, breaks: false });
const headingSelector = "h1, h2, h3, h4, h5, h6";

/** The id that a heading gets from its text, which links to it end with. */
export function headingSlug(title: string): string {
	return title
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, "")
		.replace(/\s/g, "-");
}

function markAlerts(body: DocumentFragment): void {
	for (const quote of body.querySelectorAll("blockquote")) {
		const marker = quote.firstElementChild;
		if (marker?.tagName !== "P") continue;
		const label = marker.textContent?.trim();
		if (label !== "[!WARNING]" && label !== "[!CAUTION]") continue;

		const title = label === "[!WARNING]" ? "Warning" : "Caution";
		quote.classList.add("markdown-alert", `markdown-alert-${title.toLowerCase()}`);
		marker.classList.add("markdown-alert-title");
		marker.textContent = title;
	}
}

export function parseMarkdown(source: string): ParsedMarkdown {
	return sanitizeMarkdown(marked.parse(source, { async: false }));
}

export function sanitizeMarkdown(html: string, usedSlugs = new Set<string>(), allowHints = false): ParsedMarkdown {
	const body = DOMPurify.sanitize(html, {
		RETURN_DOM_FRAGMENT: true,
		ALLOWED_TAGS: [
			"h1",
			"h2",
			"h3",
			"h4",
			"h5",
			"h6",
			"p",
			"a",
			"strong",
			"em",
			"del",
			"ul",
			"ol",
			"li",
			"pre",
			"code",
			"blockquote",
			"table",
			"thead",
			"tbody",
			"tr",
			"th",
			"td",
			"hr",
			"br",
			"img",
			...(allowHints ? ["details", "summary"] : []),
		],
		ALLOWED_ATTR: ["href", "title", "src", "alt", "align", "start"],
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false,
	});
	const headings: MarkdownHeading[] = [];

	for (const element of body.querySelectorAll(headingSelector)) {
		const title = element.textContent?.trim() ?? "";
		const base = headingSlug(title);
		let id = base;
		for (let count = 1; usedSlugs.has(id); count++) id = `${base}-${count}`;
		usedSlugs.add(id);
		const level = Number(element.tagName[1]);
		element.setAttribute("data-heading", id);
		headings.push({ level, id, title });
	}

	markAlerts(body);
	return { body, headings };
}
