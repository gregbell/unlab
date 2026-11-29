import DOMPurify from "dompurify";
import { Marked, type Token, type Tokens } from "marked";
import { isMap, parseDocument } from "yaml";
import { parseMachineName } from "../../model/index.ts";
import { sanitizeMarkdown } from "../markdown/markdown.ts";

export type ExerciseCommand = { kind: "lab"; code: string } | { kind: "sh"; machine: string; code: string };
export interface ExerciseCheck {
	id: string;
	text: string;
	labelHtml?: string;
	command?: ExerciseCommand;
	expect?: string;
}
export type ExerciseBlock =
	| { kind: "markdown"; html: string }
	| { kind: "command"; command: ExerciseCommand }
	| { kind: "check"; check: ExerciseCheck };
export interface ExerciseStep {
	title: string;
	id: string;
	blocks: ExerciseBlock[];
}
export interface ExerciseDocument {
	source: string;
	trusted: boolean;
	title: string;
	level?: "beginner" | "intermediate" | "advanced";
	minutes?: number;
	intro: ExerciseBlock[];
	steps: ExerciseStep[];
	setup?: string;
	teardown?: { title: string; blocks: ExerciseBlock[]; code: string };
	manualLinks: { chapter: string; anchor: string; text: string }[];
}

function webUrl(href: string, base?: string): URL {
	const url = new URL(href, base);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
		throw new Error("Use an HTTP or HTTPS URL without credentials.");
	}
	return url;
}

function rawUrl(href: string): URL {
	const url = webUrl(href);
	if (url.origin === "https://github.com" && /^\/[^/]+\/[^/]+\/blob\/.+\/.+/.test(url.pathname)) {
		url.hostname = "raw.githubusercontent.com";
		url.pathname = url.pathname.replace(/^(\/[^/]+\/[^/]+)\/blob\//, "$1/");
	}
	return url;
}

type ExerciseLink =
	| { kind: "manual"; chapter: string; anchor: string }
	| { kind: "anchor" | "exercise" | "external"; href: string }
	| { kind: "blocked" };

export function exerciseLink(href: string, source: string): ExerciseLink {
	try {
		const url = webUrl(href, source);
		const raw = rawUrl(url.href);
		const current = rawUrl(source);
		if (raw.hash && raw.href.split("#")[0] === current.href.split("#")[0]) return { kind: "anchor", href: raw.hash };
		const manual = /^\/gregbell\/unlab\/(?:.+?)\/docs\/manual\/([^/]+)\.md$/i.exec(raw.pathname);
		if (raw.origin === "https://raw.githubusercontent.com" && manual) {
			return { kind: "manual", chapter: manual[1], anchor: decodeURIComponent(raw.hash.slice(1)) };
		}
		return { kind: /\.md$/i.test(raw.pathname) ? "exercise" : "external", href: url.href };
	} catch {
		return { kind: "blocked" };
	}
}

const markdown = new Marked({
	renderer: {
		html({ text }) {
			// Keep an opening or closing hint across Markdown paragraphs. Sanitize whole raw blocks separately.
			if (/^(?:<\/?(?:details|summary)>|[^<>])*$/i.test(text)) return text;
			if (/^<\/?(?:script|style)(?:\s[^>]*)?>$/i.test(text)) return text;
			return DOMPurify.sanitize(text, {
				ALLOWED_TAGS: ["details", "summary"],
				ALLOWED_ATTR: [],
				ALLOW_DATA_ATTR: false,
				ALLOW_ARIA_ATTR: false,
			});
		},
	},
});

function metadata(markdown: string): { body: string } & Pick<ExerciseDocument, "level" | "minutes"> {
	const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(markdown);
	if (!match) return { body: markdown };
	const yaml = parseDocument(match[1]);
	if (yaml.errors.length || !isMap(yaml.contents)) return { body: markdown };
	const result: ReturnType<typeof metadata> = { body: markdown.slice(match[0].length) };
	const level = yaml.get("level");
	const minutes = yaml.get("minutes");
	if (level === "beginner" || level === "intermediate" || level === "advanced") result.level = level;
	else if (yaml.has("level")) throw new Error("level must be beginner, intermediate or advanced.");
	if (typeof minutes === "number" && Number.isSafeInteger(minutes) && minutes >= 0) result.minutes = minutes;
	else if (yaml.has("minutes")) throw new Error("minutes must be a whole number.");
	return result;
}

function command(code: string, lang?: string): ExerciseCommand | undefined {
	const words = lang?.trim().split(/\s+/) ?? [];
	if (words[0] === "lab" && words.length === 1) return { kind: "lab", code };
	if (words[0] !== "sh" || words.length === 1) return;
	const machine = parseMachineName(words[1]);
	if (words.length !== 2 || !machine || machine === "all") throw new Error("A shell block needs one machine name.");
	return { kind: "sh", machine, code };
}

function isList(token: Token): token is Tokens.List {
	return token.type === "list" && Array.isArray(token.items);
}

function hasTask(list: Tokens.List): boolean {
	return list.items.some((item) => item.task || item.tokens.some((t) => isList(t) && hasTask(t)));
}

function checkCommands(tokens: Token[], check: ExerciseCheck): Token[] {
	const prose: Token[] = [];
	for (const token of tokens) {
		if (token.type !== "code") {
			prose.push(token);
			continue;
		}
		if (token.lang?.trim() === "text expect") {
			if (!check.command || check.expect !== undefined) throw new Error("An expect block follows one check command.");
			check.expect = token.text;
		} else {
			const cmd = command(token.text, token.lang);
			if (!cmd) {
				if (/^lab\s+(setup|teardown)$/.test(token.lang ?? "")) throw new Error("A lifecycle block cannot be a check.");
				prose.push(token);
				continue;
			}
			if (check.command) throw new Error("A check has only one command.");
			check.command = cmd;
		}
	}
	if (check.command?.kind === "lab" && check.expect === undefined)
		throw new Error("A lab check needs a text expect block.");
	return prose;
}

export function parseExercise(markdownSource: string, source: string): ExerciseDocument {
	const url = webUrl(source);
	const raw = rawUrl(source);
	const { body, ...fields } = metadata(markdownSource.replace(/\r\n?/g, "\n"));
	const doc: ExerciseDocument = {
		source: url.href,
		trusted:
			raw.origin === "https://raw.githubusercontent.com" &&
			/^\/gregbell\/unlab\/(?:refs\/heads\/)?main\//i.test(raw.pathname),
		title: url.pathname.split("/").pop() || url.hostname,
		intro: [],
		steps: [],
		manualLinks: [],
		...fields,
	};
	const tokens = markdown.lexer(body);
	const title = tokens.find((token) => token.type === "heading" && token.depth === 1);
	const usedSlugs = new Set<string>();
	let blocks = doc.intro;
	let ordinary: Token[] = [];
	let checks = 0;

	function render(tokens: Token[]) {
		const { body } = sanitizeMarkdown(markdown.parser(tokens), usedSlugs, true);
		for (const link of body.querySelectorAll("a[href]")) {
			const attr = link.getAttribute("href") ?? "";
			const target = exerciseLink(attr, source);
			if (target.kind === "blocked") {
				link.removeAttribute("href");
				continue;
			}
			link.setAttribute("href", webUrl(attr, source).href);
			link.setAttribute("rel", "noopener noreferrer");
			link.setAttribute("target", "_blank");
			if (
				target.kind === "manual" &&
				!doc.manualLinks.some((m) => m.chapter === target.chapter && m.anchor === target.anchor)
			) {
				doc.manualLinks.push({
					chapter: target.chapter,
					anchor: target.anchor,
					text: link.textContent || target.chapter,
				});
			}
		}
		for (const img of body.querySelectorAll<HTMLImageElement>("img[src]")) {
			try {
				img.crossOrigin = "anonymous";
				img.src = webUrl(img.getAttribute("src") ?? "", raw.href).href;
				img.referrerPolicy = "no-referrer";
			} catch {
				img.removeAttribute("src");
			}
		}
		const div = document.createElement("div");
		div.append(body);
		return div;
	}

	function flush() {
		if (!ordinary.length) return;
		const html = render(ordinary).innerHTML;
		ordinary = [];
		if (html.trim()) blocks.push({ kind: "markdown", html });
	}

	function appendList(list: Tokens.List) {
		let plain: Tokens.ListItem[] = [];
		let first = 0;

		function emitPlain() {
			if (plain.length) ordinary.push({ ...list, start: list.ordered ? Number(list.start) + first : "", items: plain });
			plain = [];
		}

		for (const [index, item] of list.items.entries()) {
			const children = item.tokens.filter(isList).filter(hasTask);
			const content = item.tokens.filter((t) => t.type !== "checkbox" && !(isList(t) && children.includes(t)));
			if (!item.task) {
				if (!plain.length) first = index;
				plain.push(children.length ? { ...item, tokens: content } : item);
			} else {
				emitPlain();
				flush();
				const label = content.shift();
				const wrapper = render(label ? [label] : []);
				const el = wrapper.querySelector("p") ?? wrapper;
				const check: ExerciseCheck = { id: `check-${++checks}`, text: el.textContent.trim() };
				if (el.childElementCount) check.labelHtml = el.innerHTML;
				ordinary.push(...checkCommands(content, check));
				blocks.push({ kind: "check", check });
			}
			if (children.length) {
				emitPlain();
				for (const child of children) appendList(child);
			}
		}
		emitPlain();
	}

	for (const token of tokens) {
		if (token === title || (token.type === "heading" && token.depth === 2)) {
			flush();
			const heading = sanitizeMarkdown(markdown.parser([token]), usedSlugs).headings[0];
			if (token === title) doc.title = heading.title;
			else {
				if (doc.teardown) throw new Error("The teardown block belongs in the final section.");
				blocks = [];
				doc.steps.push({ title: heading.title, id: heading.id, blocks });
			}
		} else if (token.type === "code") {
			const role = token.lang?.trim().replace(/\s+/g, " ");
			if (role === "text expect") throw new Error("A text expect block belongs under a check command.");
			if (role === "lab setup") {
				if (doc.setup !== undefined || doc.steps.length || doc.teardown)
					throw new Error("Use one setup block before the first step.");
				flush();
				doc.setup = token.text;
			} else if (role === "lab teardown") {
				const step = doc.steps.at(-1);
				if (!step || doc.teardown) throw new Error("Use one teardown block in the final section.");
				flush();
				doc.steps.pop();
				doc.teardown = { title: step.title, blocks, code: token.text };
			} else {
				const cmd = command(token.text, token.lang);
				if (!cmd) ordinary.push(token);
				else {
					flush();
					blocks.push({ kind: "command", command: cmd });
				}
			}
		} else if (isList(token) && blocks !== doc.intro && !doc.teardown && hasTask(token)) {
			appendList(token);
		} else ordinary.push(token);
	}
	flush();
	return doc;
}

export async function loadExercise(source: string, signal?: AbortSignal): Promise<ExerciseDocument> {
	try {
		const raw = rawUrl(source);
		const response = await fetch(raw, { credentials: "omit", referrerPolicy: "no-referrer", signal });
		if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
		let effective = source;
		if (response.redirected) effective = response.url;
		return parseExercise(await response.text(), effective);
	} catch (error) {
		throw new Error(`${source}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
}

export function firstMissingLine(output: string, expect: string): string | undefined {
	const lines = output.split("\n").map((line) => line.trim());
	let cursor = 0;
	for (const expected of expect.split("\n").map((line) => line.trim())) {
		const parts = expected.split("…");
		const matches = (line: string) => {
			if (!line.startsWith(parts[0]) || !line.endsWith(parts[parts.length - 1])) return false;
			if (parts.length === 1) return line === expected;
			let end = parts[0].length;
			for (const part of parts.slice(1, -1)) {
				const next = line.indexOf(part, end);
				if (next < 0) return false;
				end = next + part.length;
			}
			return end <= line.length - parts[parts.length - 1].length;
		};
		while (cursor < lines.length && !matches(lines[cursor])) cursor++;
		if (cursor === lines.length) return expected;
		cursor++;
	}
}
