import { describe, expect, it } from "vitest";
import { reviewText } from "./review.ts";
import { parseNotebook } from "./source.ts";

const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;
const reach =
	"Machines can contact each other and use the package gateway. Reload discards guest files and shell state. CLI, SSH sharing and general forwarding are disabled.";

describe("reviewText", () => {
	it("names the scope and the origin, counts what runs and shows every command in full", () => {
		const cells = parseNotebook(
			[fence("unlab", "spawn 1"), fence("text", "shown"), fence("", "plain"), fence("sh node1", "id\nuname")].join(
				"\n\n",
			),
		);
		expect(reviewText({ scope: "Run all in the working lab", origin: "https://example.test/a.unlab.md", cells })).toBe(
			[
				"Run all in the working lab",
				"https://example.test/a.unlab.md",
				reach,
				"2 runnable · Ignored: text, example",
				"unlab\nspawn 1\n\nsh node1\nid\nuname",
			].join("\n\n"),
		);
	});

	it("calls a document that was written here local, and says when nothing is ignored", () => {
		const cells = parseNotebook(fence("unlab", "ls"));
		expect(reviewText({ scope: "Run cell", origin: "", cells })).toBe(
			["Run cell", "Local document", reach, "1 runnable · Ignored: none", "unlab\nls"].join("\n\n"),
		);
	});
});
