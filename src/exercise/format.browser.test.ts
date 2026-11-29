import { afterEach, describe, expect, it, vi } from "vitest";
import { exerciseLink, firstMissingLine, loadExercise, parseExercise } from "./format.ts";

const source = "https://github.com/gregbell/unlab/blob/main/docs/exercises/one.md";
const fence = (info: string, body: string) => [`\`\`\`${info}`, body, "```"].join("\n");
const nested = (block: string) =>
	block
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n");

describe("exercise format", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("parses the authored actions and keeps typed commands separate", () => {
		const input = [
			"---\nlevel: beginner\nminutes: 15\nunknown: true\n---",
			"# The lab",
			fence("lab setup", "spawn 1"),
			"## Try it",
			fence("sh client", "pwd"),
			`- [x] It works\n\n${nested(fence("lab", "topology"))}\n\n${nested(fence("text expect", "client…up"))}`,
			"## Finish",
			fence("lab teardown", "rm client"),
		].join("\n\n");
		const doc = parseExercise(input, source);
		expect(doc).toMatchObject({
			title: "The lab",
			level: "beginner",
			minutes: 15,
			trusted: true,
			setup: "spawn 1",
			teardown: { title: "Finish", code: "rm client" },
		});
		expect(doc.steps).toEqual([
			{
				title: "Try it",
				id: "try-it",
				blocks: [
					{ kind: "command", command: { kind: "sh", machine: "client", code: "pwd" } },
					{
						kind: "check",
						check: { id: "check-1", text: "It works", command: { kind: "lab", code: "topology" }, expect: "client…up" },
					},
				],
			},
		]);
	});

	it("renders plain Markdown, reference links, hint markup and safe anchors", () => {
		const input = [
			"| Name | Value |\n|---|---|\n| First | One |",
			"A [manual][m] and [next chapter](two.md).",
			fence("bash", "echo ok"),
			"<details><summary>Hint</summary>",
			"Read **this**.",
			"</details>",
			'<button onclick="bad()">Ignore</button><script>bad()</script><style>body{}</style>',
			"[m]: ../manual/networks.md#cables",
		].join("\n\n");
		const doc = parseExercise(input, source);
		expect(doc.steps).toEqual([]);
		expect(doc.title).toBe("one.md");
		expect(doc.manualLinks).toEqual([{ chapter: "networks", anchor: "cables", text: "manual" }]);
		const first = doc.intro[0];
		if (first.kind !== "markdown") throw new Error("expected Markdown");
		const body = new DOMParser().parseFromString(first.html, "text/html");
		expect(body.querySelector("td")?.textContent).toBe("First");
		expect(body.querySelector("details summary")?.textContent).toBe("Hint");
		expect(body.querySelector("details strong")?.textContent).toBe("this");
		expect(body.querySelector("a")?.rel).toBe("noopener noreferrer");
		expect(body.querySelector("script,style,button,[onclick]")).toBeNull();
		expect(body.querySelector("code")?.textContent).toBe("echo ok\n");
		expect(first.html).not.toContain("bad()");
	});

	it("preserves ordinary prose and links around nested task items", () => {
		const doc = parseExercise(
			"## Task\n- Follow the list\n  - [x] See [networks](../manual/networks.md)\n\n    Read the chapter first.\n\n  - [ ] Finished",
			source,
		);
		const checks = doc.steps[0].blocks.flatMap((block) => (block.kind === "check" ? [block.check] : []));
		expect(checks.map((c) => c.text)).toEqual(["See networks", "Finished"]);
		expect(checks[0].labelHtml).toContain('rel="noopener noreferrer"');
		expect(doc.manualLinks[0].chapter).toBe("networks");
		expect(doc.steps[0].blocks.flatMap((b) => (b.kind === "markdown" ? [b.html] : [])).join("")).toContain(
			"Read the chapter first.",
		);
	});

	it("routes document fragments, Markdown chapters and the built-in Manual", () => {
		expect(exerciseLink("#section", source)).toEqual({ kind: "anchor", href: "#section" });
		expect(exerciseLink("../manual/networks.md#cables", source)).toEqual({
			kind: "manual",
			chapter: "networks",
			anchor: "cables",
		});
		expect(exerciseLink("next.md", source)).toEqual({ kind: "exercise", href: source.replace("one.md", "next.md") });
		expect(exerciseLink("javascript:alert(1)", source)).toEqual({ kind: "blocked" });
	});

	it("fetches raw GitHub files without credentials and reports HTTP failures", async () => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response("# Open"))
			.mockResolvedValueOnce(new Response(null, { status: 404 }));
		vi.stubGlobal("fetch", fetch);
		expect((await loadExercise(source)).title).toBe("Open");
		expect(fetch.mock.calls[0][0].href).toBe(
			"https://raw.githubusercontent.com/gregbell/unlab/main/docs/exercises/one.md",
		);
		expect(fetch.mock.calls[0][1].credentials).toBe("omit");
		await expect(loadExercise(source)).rejects.toThrow(`${source}: HTTP 404`);
	});

	it("requires consent for pull refs, forks, alternate origins and redirected content", async () => {
		for (const untrusted of [
			source.replace("main", "refs/pull/1/head"),
			source.replace("gregbell", "other"),
			source.replace("github.com", "github.com.example.org"),
		]) {
			expect(parseExercise("", untrusted).trusted).toBe(false);
		}
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue({ ok: true, redirected: true, url: "https://example.org/file.md", text: async () => "" }),
		);
		expect((await loadExercise(source)).trusted).toBe(false);
	});

	it("rejects a second setup, a misplaced teardown and a shell target list", () => {
		expect(() => parseExercise([fence("lab setup", "a"), fence("lab setup", "b")].join("\n\n"), source)).toThrow(
			/one setup/,
		);
		expect(() => parseExercise(`## First\n\n${fence("lab teardown", "a")}\n\n## Another`, source)).toThrow(
			/final section/,
		);
		expect(() => parseExercise(fence("sh node1,node2", "ls"), source)).toThrow(/one machine/);
	});

	it("matches expected lines in order with literal punctuation and Unicode ellipses", () => {
		const output = "  x.a  \nnoise\ny abc z";
		expect(firstMissingLine(output, "x.a\ny…z")).toBeUndefined();
		expect(firstMissingLine(output, "y…z\nx.a")).toBe("x.a");
		expect(firstMissingLine(output, "x*a")).toBe("x*a");
	});
});
