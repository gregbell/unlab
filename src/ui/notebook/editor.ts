import DOMPurify from "dompurify";
import { Marked } from "marked";
import { button, el, menu } from "./dom.ts";
import { type Cell, fence, parseNotebook, type Range, splice } from "./source.ts";

const markdown = new Marked({ renderer: { html: () => "", image: ({ text }) => text } });
function renderProse(node: HTMLElement, text: string) {
	node.innerHTML = DOMPurify.sanitize(markdown.parse(text, { async: false }), {
		ALLOWED_TAGS: [
			"h1",
			"h2",
			"h3",
			"h4",
			"p",
			"em",
			"strong",
			"code",
			"pre",
			"ul",
			"ol",
			"li",
			"blockquote",
			"hr",
			"br",
			"del",
			"table",
			"thead",
			"tbody",
			"tr",
			"th",
			"td",
			"a",
		],
		ALLOWED_ATTR: ["href"],
	});
}

export interface EditorActions {
	save: (source: string) => void;
	run: (cell: Cell, index: number, advance: boolean) => void;
	terminal: (cell: Cell) => void;
	result: (index: number, node: HTMLElement, cell: Cell) => void;
	change: (from: number, to: number | null, copy: boolean) => void;
}
export function editor(root: HTMLElement, initial: string, a: EditorActions) {
	let source = initial;
	const history: string[] = [];
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	let ranges: Range[] = [];
	function update(range: Range, next: string, structural = false) {
		const updated = splice(source, range, next);
		if (source === updated) return;
		if (structural) history.push(source);
		const delta = updated.length - source.length;
		for (const other of ranges.slice(ranges.indexOf(range) + 1)) {
			other.start += delta;
			other.end += delta;
		}
		range.end += delta;
		source = updated;
		a.save(source);
		if (structural) draw();
	}
	function undo() {
		const previous = history.pop();
		if (previous !== undefined) {
			source = previous;
			a.save(source);
			draw();
		}
	}
	function prose(start: number, end: number) {
		const range = { start, end };
		ranges.push(range);
		const area = el("div", "prose");
		const current = () => source.slice(range.start, range.end);
		const preview = () => renderProse(area, current());
		area.contentEditable = "plaintext-only";
		area.setAttribute("role", "textbox");
		area.setAttribute("aria-label", "Write Markdown");
		area.dataset.placeholder = start === 0 ? "Untitled" : "Type / to insert a command";
		preview();
		function insert() {
			const before = current();
			const caret = document.getSelection();
			const pos = caret?.anchorNode?.parentNode === area ? caret.anchorOffset : before.length;
			const add = (value: string) => {
				const left = before.slice(0, pos);
				const right = before.slice(pos);
				update(range, left + (left ? eol + eol : "") + value + eol + eol + right, true);
				const next = Array.from(root.querySelectorAll<HTMLElement>(".command pre")).find(
					(n) => Number(n.dataset.source) >= start + left.length,
				);
				next?.focus();
			};
			menu(area, {
				Shell: () => add(fence("bash client", "", eol)),
				unLAB: () => add(fence("unlab", "", eol)),
				Heading: () => add("## Heading"),
				"Code example": () => add(fence("text", "", eol)),
			});
		}
		area.onfocus = () => {
			area.textContent = current().replace(/\r\n/g, "\n");
			area.classList.add("writing");
		};
		area.oninput = () => update(range, area.textContent.replace(/\r?\n/g, eol));
		area.onblur = () => {
			area.classList.remove("writing");
			preview();
		};
		area.onkeydown = (e) => {
			if (
				e.key === "/" &&
				!(document.getSelection()?.anchorNode?.textContent ?? "")
					.slice(0, document.getSelection()?.anchorOffset ?? 0)
					.split("\n")
					.at(-1)
					?.trim()
			) {
				e.preventDefault();
				insert();
			}
		};
		const wrap = el("div", "paragraph");
		const plus = button(
			"+",
			"Insert block",
			() => {
				area.focus();
				insert();
			},
			"insert",
		);
		wrap.append(plus, area);
		root.append(wrap);
	}
	function command(c: Cell, i: number) {
		const range = { start: c.start, end: c.end };
		ranges.push(range);
		const section = el("section", "execution");
		const command = el("div", "command");
		const code = el("pre");
		code.dataset.source = String(c.start);
		code.contentEditable = "plaintext-only";
		code.spellcheck = false;
		code.textContent = c.code;
		code.setAttribute("aria-label", "Edit command");
		code.setAttribute("role", "textbox");
		const live = () => parseNotebook(source).find((x) => x.start === range.start);
		const run = (advance = false) => {
			const current = live();
			if (current?.kind === "run") a.run(current, i, advance);
		};
		const play = button("▶", "Run cell", () => run(), "run");
		const target = button(
			c.info,
			"Edit destination",
			() => {
				const value = prompt("Interpreter and target, e.g. bash client:sh1 or unlab", live()?.info);
				if (value !== null && !/[\r\n`]/.test(value)) update(range, fence(value, code.textContent, eol), true);
			},
			"destination",
		);
		const result = el("div", "feedback");
		const more = button("•••", "Cell actions", () => {
			const move = (to: number | null, copy = false) => {
				const cells = parseNotebook(source);
				const from = cells[i],
					other = to !== null ? cells[to] : null;
				if (!from || (!copy && to !== null && !other)) return;
				const raw = source.slice(from.start, from.end);
				let next = splice(source, from, copy ? raw + eol + eol + raw : "");
				if (other && !copy) {
					const [first, last] = from.start < other.start ? [from, other] : [other, from];
					next =
						source.slice(0, first.start) +
						source.slice(last.start, last.end) +
						source.slice(first.end, last.start) +
						source.slice(first.start, first.end) +
						source.slice(last.end);
				}
				history.push(source);
				source = next;
				a.change(i, to, copy);
				a.save(source);
				draw();
			};
			menu(more, {
				"Open terminal": () => a.terminal(live() ?? c),
				"Move up": () => move(i - 1),
				"Move down": () => move(i + 1),
				Duplicate: () => move(i + 1, true),
				Delete: () => move(null),
				"Undo structural edit": undo,
			});
		});
		const actions = el("div", "actions");
		actions.append(target, more);
		command.append(play, code, actions);
		section.append(command, result);
		root.append(section);
		const refresh = () => {
			const updated = live();
			play.disabled = updated?.kind !== "run";
			if (updated) a.result(i, result, updated);
		};
		code.oninput = () => {
			update(range, fence(c.info, code.textContent, eol));
			refresh();
		};
		code.onkeydown = (e) => {
			if (e.key === "Enter" && (e.shiftKey || e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				run(e.shiftKey);
			}
		};
		refresh();
	}
	function draw() {
		ranges = [];
		root.replaceChildren();
		let offset = source.startsWith("\ufeff") ? 1 : 0;
		const cells = parseNotebook(source);
		for (const [i, c] of cells.entries()) {
			if (c.kind === "example" || c.kind === "invalid") continue;
			prose(offset, c.start);
			command(c, i);
			offset = c.end;
		}
		prose(offset, source.length);
	}
	draw();
	return { draw, undo, source: () => source };
}
