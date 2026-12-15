import DOMPurify from "dompurify";
import { Marked } from "marked";
import type { KeyedCell, NotebookDocument, SourceEdit } from "./document.ts";
import { button, el, menu } from "./dom.ts";
import { type HueOf, hueStyle } from "./hue.ts";
import { type Cell, fence, type Range } from "./source.ts";
import { destination } from "./target.ts";
import { caret, point, read, select, shown } from "./text.ts";

const markdown = new Marked({ renderer: { html: () => "", image: ({ text }) => text } });
function renderProse(node: HTMLElement, text: string, hueOf: HueOf) {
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
	for (const child of [...node.childNodes])
		if (child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()) child.remove();
	for (const inline of node.querySelectorAll("code")) {
		const identity = hueStyle(hueOf(inline.textContent));
		if (identity) inline.style.setProperty("--identity", identity);
	}
}

export interface EditorActions {
	targets: () => string[];
	hue: HueOf;
	run: (cell: KeyedCell, advance: boolean) => void;
	terminal: (cell: Cell) => void;
	/** Draws what the page has to show under a cell. */
	result: (node: HTMLElement, cell: KeyedCell) => void;
}
/** Draws a document for editing. Every change it makes goes to the document as an edit. */
export function editor(root: HTMLElement, doc: NotebookDocument, a: EditorActions) {
	const { eol } = doc;
	let ranges: Range[] = [];
	// The area that the document's last step of typing is in: Undo takes back a structural edit, or what was typed in
	// one area since it took the focus, and never the changes made after it.
	let typing: Range | undefined;
	const rangeOf = new WeakMap<Element, Range>();
	// What draws the machine names of each area that is on the page.
	let colorings: (() => void)[] = [];
	const kinds = () =>
		doc
			.cells()
			.map((c) => c.kind)
			.join();
	// What a blur changes waits while a mouse button is down, as it also is during a tap. A click needs its press and
	// release on one element, and the caret goes where the press landed, so neither may move in between.
	let press: { x: number; y: number } | undefined;
	const waiting: (() => void)[] = [];
	const settle = (change: () => void) => {
		if (press) waiting.push(change);
		else change();
	};
	root.onmousedown = (e) => {
		press = { x: e.clientX, y: e.clientY };
		const lifted = new AbortController();
		const lift = () => {
			press = undefined;
			lifted.abort();
			// The click follows the release in the same task.
			setTimeout(() => {
				for (const change of waiting.splice(0)) change();
			});
		};
		// Dragging selected text ends with dragend and no mouseup.
		for (const type of ["mouseup", "dragend"]) addEventListener(type, lift, { capture: true, signal: lifted.signal });
	};
	function update(range: Range, text: string, structural = false) {
		const length = doc.source.length;
		const continues = !structural && typing === range;
		if (!doc.apply({ kind: "splice", range, text, structural, continues })) return;
		typing = structural ? undefined : range;
		const delta = doc.source.length - length;
		for (const other of ranges.slice(ranges.indexOf(range) + 1)) {
			other.start += delta;
			other.end += delta;
		}
		range.end += delta;
		if (structural) draw();
	}
	function arrange(edit: Exclude<SourceEdit, { kind: "splice" }>) {
		if (doc.apply(edit)) draw();
	}
	function undo() {
		if (doc.undo()) draw();
	}
	function prose(start: number, end: number, prev: boolean, next: boolean) {
		const range = { start, end };
		ranges.push(range);
		const gap = doc.source.slice(start, end);
		// The line breaks beside a block stay out of the editable text, so typing at an edge never joins a fence line.
		let head = prev ? (/^(?:\r?\n)+/.exec(gap)?.[0] ?? "") : "";
		let tail = /(?:\r?\n)*$/.exec(gap.slice(head.length))?.[0] ?? "";
		const area = el("div", "prose");
		rangeOf.set(area, range);
		const current = () => doc.source.slice(range.start + head.length, range.end - tail.length).replace(/\r\n/g, "\n");
		const write = (text: string, structural = false) => {
			if (text && prev) head ||= eol + eol;
			if (text && next) tail ||= eol + eol;
			update(range, head + text.replace(/\n/g, eol) + tail, structural);
		};
		let structure = "";
		const preview = () => renderProse(area, current(), a.hue);
		area.contentEditable = "plaintext-only";
		area.setAttribute("role", "textbox");
		area.setAttribute("aria-label", "Write Markdown");
		area.dataset.placeholder = prev ? "Type / to insert a command" : "Untitled";
		area.dataset.source = String(start);
		preview();
		/** Offers the blocks that can replace the text from `from` to `to`. `mark` is what to select in a block of prose. */
		function insert(from: number, to = from) {
			const before = current();
			const pick = (block: string, mark?: [number, number]) => () => {
				const left = before.slice(0, from).replace(/\n+$/, "");
				const right = before.slice(to).replace(/^\n+/, "");
				const lead = left && `${left}\n\n`;
				if (!right) tail ||= eol + eol;
				write(lead + block + (right && `\n\n${right}`), true);
				if (!mark) {
					const at = range.start + head.length + lead.replace(/\n/g, eol).length;
					root.querySelector<HTMLElement>(`.command pre[data-source="${at}"]`)?.focus();
					return;
				}
				const redrawn = root.querySelector<HTMLElement>(`.prose[data-source="${range.start}"]`);
				redrawn?.focus();
				if (redrawn) select(redrawn, lead.length + mark[0], lead.length + mark[1]);
			};
			menu(
				area,
				{
					Shell: pick(fence("bash client", "")),
					unLAB: pick(fence("unlab", "")),
					Heading: pick("## Heading", [3, 10]),
					"Code example": pick(fence("text", ""), [8, 8]),
				},
				area,
			);
		}
		area.onfocus = () => {
			typing = undefined;
			structure = kinds();
			area.textContent = shown(current());
			area.classList.add("writing");
			// The browser puts the caret in the node that was pressed, and that node went with the rendered text.
			if (press) point(area, press.x, press.y);
		};
		area.oninput = (e) => {
			const text = read(area);
			write(text);
			if (!(e instanceof InputEvent) || e.inputType !== "insertText" || e.isComposing || e.data !== "/") return;
			const at = caret(area);
			if (at !== undefined && text.slice(0, at).split("\n").at(-1) === "/" && (text[at] ?? "\n") === "\n")
				insert(at - 1, at);
		};
		area.onblur = () =>
			settle(() => {
				if (document.activeElement === area || !root.contains(area)) return;
				area.classList.remove("writing");
				preview();
				// The focus has to arrive before a redraw can keep it.
				if (structure !== kinds())
					setTimeout(() => {
						if (root.contains(area)) draw();
					});
			});
		colorings.push(() => {
			if (!area.classList.contains("writing")) preview();
		});
		const wrap = el("div", "paragraph");
		const plus = button(
			"+",
			"Insert block",
			() => {
				if (document.activeElement !== area) {
					area.focus();
					select(area, current().length);
				}
				insert(caret(area) ?? current().length);
			},
			"insert",
		);
		// The caret stays in the text, so the block lands where it is.
		plus.onmousedown = (e) => e.preventDefault();
		wrap.append(plus, area);
		root.append(wrap);
	}
	function command(c: KeyedCell) {
		const range = { start: c.start, end: c.end };
		ranges.push(range);
		const section = el("section", "execution");
		const command = el("div", "command");
		const code = el("pre");
		rangeOf.set(code, range);
		code.dataset.source = String(c.start);
		code.contentEditable = "plaintext-only";
		code.spellcheck = false;
		const highlight = (body: string) => {
			code.replaceChildren();
			const words = shown(body).split(/(\s+|[=;])/);
			let first = true;
			for (const word of words) {
				if (!word) continue;
				if (/^\s+$/.test(word)) {
					if (word.includes("\n")) first = true;
					code.append(word);
					continue;
				}
				const color = word.startsWith("-")
					? "var(--flag)"
					: (hueStyle(a.hue(word)) ?? (word.includes("$") ? "var(--variable)" : first ? "var(--keyword)" : null));
				if (color) {
					const span = el("span", "", word);
					span.style.color = color;
					code.append(span);
				} else code.append(word);
				first = word === ";";
			}
		};
		code.onfocus = () => {
			typing = undefined;
		};
		code.onblur = () => highlight(read(code));
		highlight(c.code);
		colorings.push(() => {
			if (document.activeElement !== code) highlight(read(code));
		});
		code.setAttribute("aria-label", "Edit command");
		code.setAttribute("role", "textbox");
		// Prose typed since the last redraw can change this cell or take it away, so it is asked for by its id.
		const live = () => doc.cell(c.id);
		const run = (advance = false) => {
			const cell = live();
			if (cell?.kind === "run") {
				code.focus({ preventScroll: true });
				a.run(cell, advance);
			}
		};
		const play = button("", "Run cell", () => run(), "run");
		const target = button(
			c.info,
			"Edit destination",
			() => {
				destination(live()?.info ?? c.info, a.targets(), (value) => update(range, fence(value, read(code), eol), true));
			},
			"destination",
		);
		const result = el("div", "feedback");
		const more = button("•••", "Cell actions", () => {
			menu(more, {
				"Open terminal": () => a.terminal(live() ?? c),
				"Move up": () => arrange({ kind: "move", id: c.id, by: -1 }),
				"Move down": () => arrange({ kind: "move", id: c.id, by: 1 }),
				Duplicate: () => arrange({ kind: "duplicate", id: c.id }),
				Delete: () => arrange({ kind: "delete", id: c.id }),
				Undo: undo,
			});
		});
		const actions = el("div", "actions");
		if (c.session) actions.append(button("›_", `Open ${c.session}`, () => a.terminal(live() ?? c), "extra-actions"));
		actions.append(target, more);
		command.append(play, code, actions);
		section.append(command, result);
		root.append(section);
		const refresh = () => {
			const cell = live();
			play.disabled = cell?.kind !== "run";
			if (cell) a.result(result, cell);
		};
		code.oninput = () => {
			update(range, fence(c.info, read(code), eol));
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
		// The area that has the caret keeps it: its text starts where it did.
		const active = document.activeElement;
		const from = active && rangeOf.get(active);
		const kept = from && {
			area: `${active.classList.contains("prose") ? ".prose" : ".command pre"}[data-source="${from.start}"]`,
			at: caret(active),
		};
		ranges = [];
		colorings = [];
		root.replaceChildren();
		const { source } = doc;
		let offset = source.startsWith("\ufeff") ? 1 : 0;
		let prev = false;
		for (const c of doc.cells()) {
			if (c.kind === "example" && !c.diagnostic) continue;
			if (c.diagnostic) {
				prose(offset, c.end, prev, false);
				root.append(el("div", "diagnostic", `Line ${c.line} · ${c.diagnostic}`));
			} else {
				prose(offset, c.start, prev, true);
				command(c);
			}
			offset = c.end;
			prev = true;
		}
		prose(offset, source.length, prev, false);
		const again = kept && root.querySelector<HTMLElement>(kept.area);
		again?.focus({ preventScroll: true });
		if (again && kept.at !== undefined) select(again, kept.at);
	}
	draw();
	return {
		draw,
		undo,
		/** Draws the machine names again, after the lab gained or lost a machine. */
		recolor() {
			for (const color of colorings) color();
		},
	};
}
