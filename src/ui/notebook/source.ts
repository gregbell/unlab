import { Marked } from "marked";
import { parseSessionId, type SessionId } from "../../model/index.ts";

export interface Range {
	start: number;
	end: number;
}
export interface Cell extends Range {
	kind: "example" | "invalid" | "empty" | "run";
	line: number;
	header: Range;
	body: Range;
	info: string;
	code: string;
	language: string;
	session?: SessionId;
	diagnostic?: string;
}
const markdown = new Marked();
/** The top-level Markdown blocks of `text`. */
export const blocks = (text: string) => markdown.lexer(text);
export function parseNotebook(source: string) {
	const positions: number[] = [];
	const lines: number[] = [];
	let text = "",
		line = 1;
	for (let i = source.startsWith("\ufeff") ? 1 : 0; i < source.length; i++) {
		positions.push(i);
		lines.push(line);
		let ch = source[i];
		if (ch === "\r") {
			if (source[i + 1] === "\n") i++;
			ch = "\n";
		}
		if (ch === "\n") line++;
		text += ch;
	}
	positions.push(source.length);
	const range = (a: number, b: number) => ({ start: positions[a], end: positions[b] });
	const cells: Cell[] = [];
	let offset = 0;
	for (const token of blocks(text)) {
		const raw = token.raw;
		const at = offset;
		if (!text.startsWith(raw, at)) throw new Error("Cannot safely locate Markdown source. Edit the raw text.");
		offset += raw.length;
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
		const cell: Cell = {
			...range(at, end),
			line: lines[at],
			kind: "example",
			info,
			language,
			header: range(at, headerEnd),
			body: range(start, bodyEnd),
			code: text.slice(start, bodyEnd),
		};
		cells.push(cell);
		if (!open || token.type !== "code") continue;
		if (language === "lab" || language === "check") cell.diagnostic = "Inactive exercise block";
		const shell = (language === "bash" || language === "sh") && target;
		if (language !== "unlab" && !shell) continue;
		cell.kind = cell.code.trim() ? "run" : "empty";
		if (!close) cell.diagnostic = "Close the fence at the start of a line.";
		else if (language === "unlab" && target) cell.diagnostic = "unlab takes no target.";
		else if (shell) {
			const address = parseSessionId(target.includes(":") ? target : `${target}:console`);
			if (!address || address.machine === "all" || extra.length) cell.diagnostic = "Choose one machine or session.";
			else cell.session = address.session;
		}
		if (cell.diagnostic) cell.kind = "invalid";
	}
	return cells;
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
