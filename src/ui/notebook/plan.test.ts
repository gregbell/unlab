import { describe, expect, it } from "vitest";
import { createDocument } from "./document.ts";
import { freeze } from "./plan.ts";

const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;

describe("freeze", () => {
	it("plans the run cells of the document as it is", () => {
		const doc = createDocument(
			[fence("unlab", "spawn 1"), fence("text", "shown"), fence("sh node1", "id")].join("\n\n"),
		);
		const frozen = freeze(doc);
		if (frozen.kind !== "plan") throw new Error(frozen.notice);
		const { plan } = frozen;
		expect(plan.runs.map((cell) => cell.code)).toEqual(["spawn 1", "id"]);
		expect(plan.cells).toHaveLength(3);
		expect(plan.source).toBe(doc.source);
		expect(plan.revision).toBe(doc.revision);
		doc.apply({ kind: "delete", id: plan.runs[0].id });
		expect(plan.runs).toHaveLength(2);
		expect(doc.revision).not.toBe(plan.revision);
	});

	it("refuses a document with a block it cannot run, by its line", () => {
		const doc = createDocument(["Intro.", fence("unlab", "ls"), "```sh node1\nnever closed"].join("\n\n"));
		expect(freeze(doc)).toEqual({ kind: "refused", notice: "Line 7 · Close the fence at the start of a line." });
	});

	it("refuses a document with nothing to run", () => {
		expect(freeze(createDocument(`Words.\n\n${fence("text", "shown")}\n\n${fence("unlab", " ")}`))).toEqual({
			kind: "refused",
			notice: "Nothing to run",
		});
	});
});
