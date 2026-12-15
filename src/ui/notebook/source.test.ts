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
