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
