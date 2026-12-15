import fc from "fast-check";
import { expect, test } from "vitest";
import { fence, parseNotebook, splice } from "./source.ts";

test.each(["bash all", "bash x,y", "bash x:sh0", "unlab setup", "sh x --background", "sh *"])("reject %s", (header) => {
	expect(parseNotebook(fence(header, "true"))[0].kind).toBe("invalid");
});
test.each(["> ", "    ", "  ", "- "])("leave nested blocks inactive (%s)", (prefix) => {
	expect(
		parseNotebook(
			fence("bash client", "true")
				.split("\n")
				.map((line) => prefix + line)
				.join("\n"),
		).some((cell) => cell.kind === "run"),
	).toBe(false);
});
test("distinguish empty cells, examples, alternate delimiters and incomplete source", () => {
	expect(
		parseNotebook("~~~bash client:sh1\n \n~~~~\n\n~~~bas client\nx\n~~~\n\n~~~unlab\nls").map((c) => c.kind),
	).toEqual(["empty", "example", "invalid"]);
});
test("editing preserves surrounding bytes, including BOM and CRLF", () => {
	fc.assert(
		fc.property(fc.string(), (text) => {
			const start = "\ufeff# π🍊\r\n\r\n";
			const end = "\r\n\r\n<!-- keep -->";
			const source = start + fence("bash client", "echo ok", "\r\n") + end;
			const [cell] = parseNotebook(source);
			const next = fence("sh client", `${text}\n\`\`\``, "\r\n");
			const updated = splice(source, cell, next);
			expect(updated).toBe(start + next + end);
			expect(parseNotebook(updated)[0].code).toBe(`${text}\n\`\`\``);
		}),
	);
});
test.each(["", " ", "  ", "   "])("a closing fence indented by %j closes the cell", (indent) => {
	const cells = parseNotebook(`\`\`\`unlab\nls\n${indent}\`\`\`\n\n~~~bash client\npwd\n${indent}~~~~\n`);
	expect(cells.map((c) => [c.kind, c.code, c.diagnostic])).toEqual([
		["run", "ls", undefined],
		["run", "pwd", undefined],
	]);
});
test("a fence indented by four spaces stays in the body", () => {
	expect(parseNotebook("```unlab\nls\n    ```\n```\n").map((c) => [c.kind, c.code])).toEqual([["run", "ls\n    ```"]]);
});
test.each(["```", " ```", "   ````", "  ``` \t", "\t```"])(
	"a body line %j never closes the fence written around it",
	(line) => {
		const code = `echo hi\n${line}\necho bye`;
		const cells = parseNotebook(`${fence("bash client", code)}\n\n${fence("unlab", "help")}\n`);
		expect(cells.map((c) => [c.kind, c.code])).toEqual([
			["run", code],
			["run", "help"],
		]);
	},
);
test("a written fence holds any mix of indented backtick runs", () => {
	const line = fc
		.tuple(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 6 }), fc.constantFrom("", " ", "x", "\t", "~"))
		.map(([indent, ticks, rest]) => " ".repeat(indent) + "`".repeat(ticks) + rest);
	fc.assert(
		fc.property(fc.array(line, { maxLength: 6 }), (lines) => {
			const code = lines.join("\n");
			const cells = parseNotebook(`before\n\n${fence("bash client", code)}\n\n${fence("unlab", "help")}\n`);
			expect(cells.map((c) => c.code)).toEqual([code, "help"]);
		}),
	);
});
test("cells point at their source whatever the line breaks", () => {
	const block = fc.record({
		eol: fc.constantFrom("\n", "\r\n", "\r"),
		prose: fc.constantFrom("", "text", "# Title", "π🍊 two\nlines"),
		info: fc.constantFrom("unlab", "bash client", "sh server:sh1"),
		code: fc.constantFrom("ls", "echo one\necho two", "ping -c 1 peer\n\nexit"),
	});
	fc.assert(
		fc.property(fc.boolean(), fc.array(block, { minLength: 1, maxLength: 6 }), (bom, parts) => {
			let source = bom ? "﻿" : "";
			const written = parts.map(({ eol, prose, info, code }) => {
				if (prose) source += prose.replace(/\n/g, eol) + eol + eol;
				const start = source.length;
				const line = 1 + (source.slice(bom ? 1 : 0).match(/\r\n|\r|\n/g)?.length ?? 0);
				source += fence(info, code, eol) + eol + eol;
				return { start, line, info, eol, code };
			});
			const cells = parseNotebook(source);
			expect(cells.map((c) => [c.start, c.line, c.info, c.code])).toEqual(
				written.map((w) => [w.start, w.line, w.info, w.code]),
			);
			for (const [i, cell] of cells.entries()) {
				const { info, code, eol } = written[i];
				expect(source.slice(cell.start, cell.end)).toBe(fence(info, code, eol));
				expect(source.slice(cell.header.start, cell.header.end)).toBe(`\`\`\`${info}`);
				expect(source.slice(cell.body.start, cell.body.end)).toBe(code.replace(/\n/g, eol));
			}
		}),
	);
});
test("what a caller does with the cells leaves the next parse alone", () => {
	const source = "Intro\n\n```unlab\nls\n```\n";
	const cells = parseNotebook(source);
	const [cell] = cells;
	expect(() => {
		// @ts-expect-error Every caller shares these cells.
		cell.start = 0;
	}).toThrow(TypeError);
	expect(() => {
		// @ts-expect-error The list is shared too.
		cells.push(cell);
	}).toThrow(TypeError);
	expect(parseNotebook(source).map((c) => [c.start, c.end, c.code])).toEqual([[7, 22, "ls"]]);
});
test.each(["<!-- note -->\n ", "<!-- note -->\r\n\t", "<div>\n</div>\n ", "- item\nlazy ", "1. item\n\tmore\t"])(
	"a notebook ending in %j still has its cells",
	(end) => {
		expect(parseNotebook(`\`\`\`unlab\nls\n\`\`\`\n\n${end}`).map((c) => [c.kind, c.code])).toEqual([["run", "ls"]]);
	},
);
test("any Markdown has its cells located", () => {
	const line = fc.constantFrom(
		...["", " ", "\t", "a", "a ", "# h", "<!-- c -->", "<!--", "-->", "<div>", "</div>", "<?x?>", "<pre>"],
		...["[a]: /u", "[a]:", "/u 'title'", "```", "```unlab", "~~~", "    code", "\tcode", "> q", "- i", "1. i"],
		...["---", "===", "| a |", "| - |", "  - n"],
	);
	fc.assert(
		fc.property(
			fc.array(line, { maxLength: 8 }),
			fc.constantFrom("\n", "\r\n"),
			fc.constantFrom("", " ", "\t"),
			(lines, eol, end) => {
				const source = lines.join(eol) + end;
				for (const cell of parseNotebook(source))
					expect(source.slice(cell.body.start, cell.body.end).replaceAll("\r\n", "\n")).toBe(cell.code);
			},
		),
	);
});
