import { Lexer, Marked, type Token } from "marked";
import { parseSessionId, type SessionId } from "../../model/index.ts";

export interface Range {
	start: number;
	end: number;
}
/** One fenced block of a notebook. Every caller of `parseNotebook` shares the same cells, so none may change one. */
export interface Cell extends Readonly<Range> {
	readonly kind: "example" | "invalid" | "empty" | "run";
	readonly line: number;
	readonly header: Readonly<Range>;
	readonly body: Readonly<Range>;
	readonly info: string;
	readonly code: string;
	readonly language: string;
	readonly session?: SessionId;
	readonly diagnostic?: string;
}
const markdown = new Marked({
	extensions: [
		{
			// marked folds a one-character space token into the block before it as a newline, which is that character
			// everywhere but at the end, where a lone space or tab would turn into a newline the source lacks.
			name: "end",
			level: "block",
			tokenizer: (src) => (/^[ \t]+$/.test(src) ? { type: "space", raw: src } : undefined),
		},
	],
});
interface Lexed {
	source: string;
	/** The source without a byte order mark, and with every line break as one newline. */
	text: string;
	/** Where an offset in `text` is in the source. */
	position: (at: number) => number;
	blocks: readonly Token[];
	cells?: readonly Cell[];
}
// One keystroke asks about the same document several times, in the editor and in the page around it.
let last: Lexed | undefined;
function lex(source: string) {
	if (last?.source === source) return last;
	const bom = source.startsWith("\ufeff") ? 1 : 0;
	let text = source.slice(bom);
	// Where in `text` a CRLF pair became one line break.
	const pairs: number[] = [];
	if (text.includes("\r")) {
		for (let at = source.indexOf("\r\n"); at >= 0; at = source.indexOf("\r\n", at + 2))
			pairs.push(at - bom - pairs.length);
		text = text.replace(/\r\n?/g, "\n");
	}
	const position = (at: number) => {
		let low = 0,
			high = pairs.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (pairs[middle] < at) low = middle + 1;
			else high = middle;
		}
		return bom + at + low;
	};
	// Cells are blocks, so the text inside the blocks stays unread: reading it is most of the work of a full lex.
	last = { source, text, position, blocks: new Lexer(markdown.defaults).blockTokens(text) };
	return last;
}
/** The top-level Markdown blocks of a notebook. */
export const blocks = (source: string) => lex(source).blocks;
export function parseNotebook(source: string): readonly Cell[] {
	const lexed = lex(source);
	if (lexed.cells) return lexed.cells;
	const { text, position } = lexed;
	const range = (a: number, b: number) => Object.freeze({ start: position(a), end: position(b) });
	const cells: Cell[] = [];
	let offset = 0,
		line = 1;
	for (const token of lexed.blocks) {
		const raw = token.raw;
		const at = offset;
		const first = line;
		if (text.slice(at, at + raw.length) !== raw)
			throw new Error("Cannot safely locate Markdown source. Edit the raw text.");
		offset += raw.length;
		for (let i = raw.indexOf("\n"); i >= 0; i = raw.indexOf("\n", i + 1)) line++;
		if (token.type !== "code" && token.type !== "blockquote" && token.type !== "list") continue;
		const open = /^(`{3,}|~{3,})([^\n]*)/.exec(raw);
		if (!open && !/(?:^|\n)[ >\t*-]*(?:`{3,}|~{3,})/.test(raw) && token.type !== "code") continue;
		const info = (open?.[2] ?? "").replace(/^[ \t]+|[ \t]+$/g, "");
		const [language, target, ...extra] = info.split(/[ \t]+/);
		const end = at + raw.replace(/\n$/, "").length;
		const headerEnd = at + (open?.[0].length ?? 0);
		const start = Math.min(end, headerEnd + 1);
		// CommonMark lets a closing fence sit up to three spaces in.
		const close =
			open && new RegExp(`^ {0,3}${open[1][0]}{${open[1].length},}[ \\t]*$`, "m").exec(text.slice(start, end));
		const bodyEnd = close ? Math.max(start, start + close.index - 1) : end;
		const code = text.slice(start, bodyEnd);
		const shell = (language === "bash" || language === "sh") && target;
		const fenced = open && token.type === "code";
		let diagnostic: string | undefined;
		let session: SessionId | undefined;
		if (fenced && (language === "lab" || language === "check")) diagnostic = "Inactive exercise block";
		const runnable = fenced && (language === "unlab" || shell);
		if (runnable) {
			if (!close) diagnostic = "Close the fence at the start of a line.";
			else if (language === "unlab" && target) diagnostic = "unlab takes no target.";
			else if (shell) {
				const address = parseSessionId(target.includes(":") ? target : `${target}:console`);
				if (!address || address.machine === "all" || extra.length) diagnostic = "Choose one machine or session.";
				else session = address.session;
			}
		}
		cells.push(
			Object.freeze({
				...range(at, end),
				line: first,
				kind: !runnable ? "example" : diagnostic ? "invalid" : code.trim() ? "run" : "empty",
				info,
				language,
				header: range(at, headerEnd),
				body: range(start, bodyEnd),
				code,
				...(session && { session }),
				...(diagnostic && { diagnostic }),
			}),
		);
	}
	lexed.cells = Object.freeze(cells);
	return lexed.cells;
}
export function splice(source: string, range: Range, replacement: string) {
	return source.slice(0, range.start) + replacement + source.slice(range.end);
}
export function fence(info: string, code: string, eol = "\n") {
	let longest = 2;
	for (const [, run] of code.matchAll(/^ {0,3}(`+)/gm)) longest = Math.max(longest, run.length);
	const ticks = "`".repeat(longest + 1);
	return [ticks + info, code.replace(/\r?\n/g, eol), ticks].join(eol);
}
