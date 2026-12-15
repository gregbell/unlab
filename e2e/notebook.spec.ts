import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";

async function open(page: Page, name: string, source?: string) {
	await page.goto("/notebook");
	await page.getByRole("button", { name: "File menu" }).click();
	const picking = page.waitForEvent("filechooser");
	await page.getByText("Open Markdown…").click();
	await (await picking).setFiles(
		source === undefined
			? `test/notebooks/${name}.unlab.md`
			: { name: `${name}.unlab.md`, mimeType: "text/markdown", buffer: Buffer.from(source) },
	);
	await expect(page).toHaveURL(/draft=/);
}
/** Answers yes to every confirmation the browser shows, and approves every review of commands as it comes up. */
async function approve(page: Page) {
	page.on("dialog", (d) => d.accept());
	await page.addLocatorHandler(page.getByRole("button", { name: "Run reviewed commands" }), (run) => run.click());
}
/** Serve the build as a static host does, without COOP or COEP: the file, the file with .html, the folder's index.html, then `fallback` or 404. */
async function staticHost(fallback?: string) {
	const types: Record<string, string> = {
		html: "text/html",
		js: "text/javascript",
		css: "text/css",
		json: "application/json",
		wasm: "application/wasm",
		woff2: "font/woff2",
		png: "image/png",
	};
	const server = createServer(async (request, response) => {
		const path = decodeURIComponent(new URL(request.url ?? "/", "http://host").pathname);
		for (const candidate of [path, `${path}.html`, `${path.replace(/\/?$/, "/")}index.html`, fallback ?? ""]) {
			const body = candidate && (await readFile(`dist${candidate}`).catch(() => null));
			if (!body) continue;
			response.writeHead(200, {
				"Content-Type": types[candidate.split(".").pop() ?? ""] ?? "application/octet-stream",
			});
			response.end(body);
			return;
		}
		response.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
test("a static host without a fallback, like GitHub Pages, serves the built Notebook at /notebook and /notebook/", async ({
	page,
}) => {
	const host = await staticHost();
	try {
		for (const path of ["/notebook", "/notebook/"]) {
			await page.goto(host.url + path);
			await expect(page.getByRole("button", { name: "File menu" })).toBeVisible();
			await expect(page).toHaveTitle("Notebook · unLAB");
			await expect(page).toHaveURL(`${host.url}/notebook`);
		}
	} finally {
		host.close();
	}
});
test("the Notebook opens at /notebook/ with its isolation and images", async ({ page }) => {
	const host = await staticHost("/index.html");
	const remote = "https://example.test/slash.md";
	await page.route(remote, (route) =>
		route.fulfill({
			headers: { "Access-Control-Allow-Origin": "*" },
			contentType: "text/markdown",
			body: "```unlab\nls\n```\n",
		}),
	);
	await approve(page);
	try {
		await page.goto(`${host.url}/notebook/?url=${encodeURIComponent(remote)}`);
		await expect(page.getByRole("button", { name: "File menu" })).toBeVisible();
		expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
		await page.getByLabel("Run cell").click();
		await expect(page.getByLabel("Run details")).toHaveText("✓", { timeout: 60000 });
	} finally {
		host.close();
	}
});
const saved = (page: Page) =>
	page.evaluate(() => {
		const id = new URLSearchParams(location.search).get("draft");
		return JSON.parse(localStorage.getItem(`unlab.notebook.v1.${id}`) ?? "null")?.source as string | undefined;
	});
test("create and reload a local Notebook", async ({ page }) => {
	await page.goto("/notebook");
	const prose = page.getByRole("textbox").first();
	await expect(prose).toBeFocused();
	await page.keyboard.type("# My network");
	await page.keyboard.press("Enter");
	await page.keyboard.press("/");
	await page.getByRole("button", { name: "unLAB", exact: true }).click();
	await page.keyboard.type("spawn 1 debian --name client");
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await expect.poll(() => saved(page)).toBe("# My network\n\n```unlab\nspawn 1 debian --name client\n```\n\n");
	await page.reload();
	await expect(page.getByRole("heading", { name: "My network" })).toBeVisible();
	await expect(page.getByLabel("Edit command")).toHaveText("spawn 1 debian --name client");
	await expect(page.locator("article")).toHaveText(/My network.*spawn 1 debian --name client/s);
});
test("a block inserted between paragraphs lands at the caret", async ({ page }) => {
	await page.goto("/notebook");
	await expect(page.getByRole("textbox").first()).toBeFocused();
	await page.keyboard.type("One");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Two");
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("/");
	await page.getByRole("button", { name: "Shell", exact: true }).click();
	await page.keyboard.type("true");
	await expect.poll(() => saved(page)).toBe("One\n\n```bash client\ntrue\n```\n\nTwo");
	await expect(page.locator("article")).toHaveText(/One.*true.*Two/s);
});
test("the insert menu opens on a lone slash and takes its keys from the text", async ({ page }) => {
	await page.goto("/notebook");
	const prose = page.getByLabel("Write Markdown").first();
	const item = page.getByRole("button", { name: "Shell", exact: true });
	await expect(prose).toBeFocused();
	await page.keyboard.type("# Paths");
	await page.keyboard.press("Enter");
	await page.keyboard.type("/etc/hosts");
	await expect(item).toBeHidden();
	await page.keyboard.type(" and a/b");
	await expect(item).toBeHidden();
	await page.keyboard.press("Enter");
	await page.keyboard.press("/");
	await expect(item).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(item).toBeHidden();
	await expect(prose).toBeFocused();
	await page.keyboard.type("x");
	await expect.poll(() => saved(page)).toBe("# Paths\n/etc/hosts and a/b\n/x");
	await page.keyboard.press("Enter");
	const ime = await page.context().newCDPSession(page);
	await ime.send("Input.imeSetComposition", { text: "/", selectionStart: 1, selectionEnd: 1 });
	await expect(prose).toHaveText(/\/x\n\/$/);
	await expect(item).toBeHidden();
	await ime.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
	await page.keyboard.press("/");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(page.getByLabel("Edit command")).toBeFocused();
	await page.keyboard.type("ls");
	await expect.poll(() => saved(page)).toBe("# Paths\n/etc/hosts and a/b\n/x\n\n```unlab\nls\n```\n\n");

	await page.getByLabel("Insert block").last().focus();
	await page.keyboard.press("Enter");
	await expect(item).toBeVisible();
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Notes");
	await expect.poll(() => saved(page)).toBe("# Paths\n/etc/hosts and a/b\n/x\n\n```unlab\nls\n```\n\n## Notes\n\n");
	await page.getByLabel("Edit command").click();
	await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
});
test("Undo steps back one group of changes and keeps the typing before it", async ({ page }) => {
	await page.goto("/notebook");
	await expect(page.getByRole("textbox").first()).toBeFocused();
	await page.keyboard.type("# T");
	await page.keyboard.press("Enter");
	await page.keyboard.press("/");
	await page.getByRole("button", { name: "unLAB", exact: true }).click();
	await page.keyboard.type("help");
	await page.getByLabel("Write Markdown").last().click();
	await page.keyboard.type("Notes typed after the insert");
	await expect.poll(() => saved(page)).toBe("# T\n\n```unlab\nhelp\n```\n\nNotes typed after the insert");
	for (const earlier of ["# T\n\n```unlab\nhelp\n```\n\n", "# T\n\n```unlab\n\n```\n\n", "# T\n/", ""]) {
		await page.getByLabel("More options").click();
		await page.getByRole("button", { name: "Undo", exact: true }).click();
		await expect.poll(() => saved(page)).toBe(earlier);
		await expect(page.getByLabel("Edit command")).toHaveCount(earlier.includes("unlab") ? 1 : 0);
		await expect(page.getByText("Notes typed after the insert")).toHaveCount(0);
	}
});
test("a click that follows a prose edit lands on what was clicked", async ({ page }) => {
	const review = page.getByRole("dialog", { name: "Review commands" });
	const example = async (body: string) => {
		await page.keyboard.press("Control+End");
		for (const line of ["", "", "```text", body, "```"]) {
			if (line) await page.keyboard.type(line);
			else await page.keyboard.press("Enter");
			if (line && line !== "```") await page.keyboard.press("Enter");
		}
	};
	await open(page, "click", "# T\n\nIntro text.\n\n```unlab\nhelp\n```\n\nAfter\n");
	await page.getByText("Intro text.").click();
	await example("one");
	await page.getByLabel("Run cell").click();
	await expect(review.locator("pre")).toHaveText(
		/^Run cell\n\nFile · click\.unlab\.md\n\n.*\n\n1 runnable · Ignored: none\n\nunlab\nhelp$/,
	);
	await review.getByRole("button", { name: "Cancel" }).click();
	await expect(review).toHaveCount(0);
	await expect(page.locator(".result")).toHaveCount(0);
	await expect(page.getByText("one", { exact: true })).toBeVisible();

	await page.getByText("After").click();
	await example("two");
	await page.getByLabel("Edit command").click();
	await page.keyboard.press("End");
	await page.keyboard.type(" me");
	await expect(page.getByLabel("Edit command")).toBeFocused();
	await expect
		.poll(() => saved(page))
		.toBe("# T\n\nIntro text.\n\n```text\none\n```\n\n```unlab\nhelp me\n```\n\nAfter\n\n```text\ntwo\n```\n");

	await open(page, "shift", "First\n\n```bash all\nx\n```\n\nLast");
	await page.getByText("First").click();
	await page.getByText("Last").click();
	await page.keyboard.press("Control+Home");
	await page.keyboard.type("Y");
	await expect.poll(() => saved(page)).toBe("First\n\n```bash all\nx\n```\n\nYLast");
});
test("line breaks typed in a command or inserted into prose are saved", async ({ page }) => {
	await open(page, "lines", "Intro\n\n```unlab\nhelp\n```\n\nAfter\n");
	const code = page.getByLabel("Edit command");
	await code.click();
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await page.keyboard.type("ls");
	await expect.poll(() => saved(page)).toBe("Intro\n\n```unlab\nhelp\nls\n```\n\nAfter\n");
	await page.getByText("Intro").click();
	await expect(code).toHaveText(/^help\nls$/);
	await page.keyboard.press("Control+a");
	await page.keyboard.insertText("One\n\nTwo\nThree");
	await expect.poll(() => saved(page)).toContain("One\n\nTwo\nThree");

	await page.goto("/notebook");
	await expect(page.getByRole("textbox").first()).toBeFocused();
	await page.keyboard.press("/");
	await page.getByRole("button", { name: "Shell", exact: true }).click();
	await page.keyboard.type("peer=server");
	await page.keyboard.press("Enter");
	await page.keyboard.type("echo $peer");
	await expect.poll(() => saved(page)).toContain("```bash client\npeer=server\necho $peer\n```");
	await page.reload();
	await expect(page.getByLabel("Edit command")).toHaveText(/^peer=server\necho \$peer$/);
});
test("typing at an edge of prose leaves the neighbouring commands intact", async ({ page }) => {
	await open(page, "edges", "Intro\n\n```unlab\nhelp\n```\n```unlab\nls\n```\n\nAfter\n\n```bash all\nx\n```\n\nLast");
	const prose = page.getByLabel("Write Markdown");
	for (const [index, key, typed, expected] of [
		[3, "Control+Home", "Y", "```bash all\nx\n```\n\nYLast"],
		[2, "Control+Home", "X", "```\n\nXAfter\n\n```bash all\nx\n```\n\nYLast"],
		[1, "Control+End", "between", "```\nbetween\n\n```unlab\nls\n```\n\nXAfter"],
		[0, "Control+End", "abc", "Introabc\n\n```unlab\nhelp\n```\nbetween"],
	] as const) {
		await prose.nth(index).click();
		await page.keyboard.press(key);
		await page.keyboard.type(typed);
		await expect.poll(() => saved(page)).toContain(expected);
	}
	await page.getByLabel("Edit command").first().click();
	await expect(page.getByLabel("Edit command")).toHaveText(["help", "ls"]);
	await expect(page.locator(".diagnostic")).toContainText("Choose one machine or session.");
	await expect(prose.nth(0)).toHaveText("Introabc");
	await expect(prose.nth(1)).toHaveText("between");
	await expect(prose.nth(2)).toContainText("XAfter");
	await expect(prose.nth(3)).toHaveText("YLast");

	await open(page, "end", "```unlab\nhelp\n```");
	await prose.last().click();
	await page.keyboard.type("end");
	await expect.poll(() => saved(page)).toBe("```unlab\nhelp\n```\n\nend");
});
test("working run and Verify use independent Debian guests", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await expect(page.locator(".run")).toHaveCount(3);
	await page.getByLabel("Run all").click();
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("Verify passed", { timeout: 60000 });
	await page.locator(".command").nth(1).hover();
	await page.getByLabel("Cell actions").nth(1).click();
	await page.getByText("Open terminal").click();
	await expect(page.locator(".window")).toBeVisible();
	await page.keyboard.type("peer=router");
	await page.keyboard.press("Enter");
	await page.getByLabel("Minimize").click();
	await page.locator(".run").last().click();
	await expect(page.locator(".result").last()).toContainText("Failed");
});
test("keys typed as soon as a terminal opens reach its shell", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.locator(".run").first().click();
	await expect(page.getByLabel("Run details")).toBeVisible({ timeout: 60000 });
	await page.locator(".command").nth(1).hover();
	await page.getByLabel("Cell actions").nth(1).click();
	await page.getByText("Open terminal").click();
	await expect(page.locator(".window")).toBeVisible();
	await page.keyboard.type("echo typed-$((6*7))");
	await page.keyboard.press("Enter");
	await expect(page.locator(".window")).toContainText("typed-42");
});
test("Show packets keeps a run's packets until the capture drops them", async ({ page }) => {
	test.setTimeout(300000);
	await approve(page);
	const blast = (count: number) => `\`\`\`bash a\nfor i in $(seq ${count}); do echo x >/dev/udp/b/9; done\n\`\`\``;
	await open(
		page,
		"packets",
		[
			"```unlab\nspawn 1 debian --name a\nspawn 1 debian --name b\n```",
			"```bash a\nping -c 2 b\n```",
			blast(1000),
			blast(11000),
		].join("\n\n"),
	);
	const run = async (i: number) => {
		await page.locator(".run").nth(i).click();
		await expect(page.locator(".feedback").nth(i).getByLabel("Run details")).toHaveText("✓", { timeout: 200000 });
	};
	const packets = page.locator('.window[aria-label^="Packets"] pre');
	const show = async () => {
		await page.locator(".feedback").nth(1).getByLabel("Result actions").click();
		await page.getByRole("button", { name: "Show packets" }).click();
	};
	for (const i of [0, 1, 2]) await run(i);
	await show();
	await expect(packets).toContainText("ICMP");
	await expect(packets).not.toContainText("expired");
	await page.getByLabel("Close").click();
	await run(3);
	await show();
	await expect(packets).toContainText("This interval has expired");
	await expect(packets).not.toContainText("ICMP");
});
test("Verify fails when a required assignment was only made manually", async ({ page }) => {
	await approve(page);
	await open(page, "terminal-only");
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("exit 1", { timeout: 60000 });
});

test("remote source is inert, reviewed, edited and restored without refetch", async ({ page }) => {
	let fetched = 0;
	const remote = "https://example.test/lesson.md";
	await page.route(remote, (route) => {
		fetched++;
		return route.fulfill({
			headers: { "Access-Control-Allow-Origin": "*" },
			contentType: "text/markdown",
			body: "# Read first\n\n![image](https://example.test/pixel)\n\n<script>alert(1)</script>\n\n```unlab\nls\n```\n",
		});
	});
	const requests: string[] = [];
	page.on("request", (r) => requests.push(r.url()));
	await page.goto(`/notebook?url=${encodeURIComponent(remote)}`);
	await expect(page).toHaveURL(/draft=/);
	await expect(page.locator(".result")).toHaveCount(0);
	expect(requests.some((r) => r.endsWith("/pixel"))).toBe(false);
	await page.getByLabel("Run cell").click();
	const review = page.getByRole("dialog", { name: "Review commands" });
	await expect(review).toContainText(remote);
	await review.getByRole("button", { name: "Cancel" }).click();
	await expect(review).toHaveCount(0);
	await page.getByLabel("Edit command").fill("topology");
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByLabel("Edit command")).toHaveText("topology");
	expect(fetched).toBe(1);
});
test("copy actions say when the browser refuses the clipboard", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator.clipboard, "writeText", {
			value: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")),
		});
	});
	const remote = "https://example.test/copy.md";
	await page.route(remote, (route) =>
		route.fulfill({
			headers: { "Access-Control-Allow-Origin": "*" },
			contentType: "text/markdown",
			body: "```unlab\nls\n```\n",
		}),
	);
	await approve(page);
	await page.goto(`/notebook?url=${encodeURIComponent(remote)}`);
	await expect(page).toHaveURL(/draft=/);
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Copy share link" }).click();
	await expect(page.getByRole("status")).toContainText("Copy failed");
	await page.getByLabel("Run cell").click();
	await expect(page.getByLabel("Run details")).toBeVisible({ timeout: 60000 });
	await page.getByLabel("Result actions").click();
	await page.getByRole("button", { name: "Submitted source" }).click();
	await expect(page.getByRole("status")).not.toContainText("Copy failed");
	await page.getByLabel("Result actions").click();
	await page.getByRole("button", { name: "Copy output" }).click();
	await expect(page.getByRole("status")).toContainText("Copy failed");
});
test("Neighbors document fits desktop and narrow screens", async ({ page }) => {
	await open(page, "neighbors");
	for (const width of [1320, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		await page.evaluate(() => document.fonts.ready);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
		await page.screenshot({ path: `/tmp/nb-${width}.png` });
	}
});

test("a machine's name takes the machine's color once the lab has it, whatever the name", async ({ page }) => {
	await approve(page);
	await open(
		page,
		"hues",
		[
			"Ping `db` from `web`.",
			"```unlab\nspawn 1 alpine --name web\nspawn 1 alpine --name db\n```",
			"```sh web\nping -c 1 db\n```",
		].join("\n\n"),
	);
	/** The color that the page gives identity hue `n`. */
	const hue = (n: number) =>
		page.locator(".unlab-notebook").evaluate((root, n) => {
			const probe = root.appendChild(document.createElement("span"));
			probe.style.color = `var(--hue-${n})`;
			const { color } = getComputedStyle(probe);
			probe.remove();
			return color;
		}, n);
	const inCommand = page.getByLabel("Edit command").last().locator("span", { hasText: /^db$/ });
	const inProse = page.locator(".prose code", { hasText: /^web$/ });
	await expect(inCommand).toHaveCount(0);
	await page.getByLabel("Run cell").first().click();
	await expect(page.getByLabel("Run details")).toHaveText("✓", { timeout: 60000 });
	await expect(inCommand).toHaveCSS("color", await hue(2));
	await expect(inProse).toHaveCSS("color", await hue(1));
	expect(await hue(1)).not.toBe(await hue(2));
});
test("Two crossings verifies and replays an edited delay, then exports only source", async ({ page }) => {
	test.setTimeout(240000);
	await approve(page);
	await open(page, "two-crossings");
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("Verify passed", { timeout: 90000 });
	await page.getByLabel("Edit command").nth(2).fill("link up server --delay 80ms");
	await page.getByLabel("More options").click();
	await page.getByText("Restart and run all").click();
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 90000 });
	await expect(page.locator(".result").nth(2)).toContainText("80");
	await expect(page.locator(".result").nth(3)).toContainText("10.88.0.12");
	await page.getByLabel("More options").click();
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export Markdown" }).click();
	const { readFile } = await import("node:fs/promises");
	const file = await readFile(await (await download).path(), "utf8");
	expect(file).toBe(
		(await readFile("test/notebooks/two-crossings.unlab.md", "utf8")).replace("--delay 40ms", "--delay 80ms"),
	);
});
test("editing a target, duplicating, lengthening a fence and reloading retains source", async ({ page }) => {
	await open(page, "reproducible");
	await page.getByLabel("Edit destination").nth(1).click();
	await page.getByLabel("Machine", { exact: true }).fill("server");
	await page.getByLabel("Session", { exact: true }).fill("sh1");
	await page.getByRole("button", { name: "Apply" }).click();
	await page.locator(".command").nth(1).hover();
	await page.getByLabel("Cell actions").nth(1).click();
	await page.getByText("Duplicate").click();
	await page.getByLabel("Edit command").nth(1).fill("echo one\n```\necho two");
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.locator(".run")).toHaveCount(4);
	await expect(page.getByLabel("Edit destination").nth(1)).toHaveText("bash server:sh1");
	await expect(page.getByLabel("Edit command").nth(2)).toHaveText("peer=server");
});
test("an indented fence line typed in a command stays inside it", async ({ page }) => {
	await open(page, "fence", "Intro\n\n```bash client\necho hi\n```\n\n```unlab\nhelp\n```\n");
	await page.getByLabel("Edit command").first().click();
	await page.keyboard.press("Control+End");
	await page.keyboard.press("Enter");
	await page.keyboard.type("   ```");
	await expect.poll(() => saved(page)).toBe("Intro\n\n````bash client\necho hi\n   ```\n````\n\n```unlab\nhelp\n```\n");
	await page.reload();
	await expect(page.getByLabel("Edit command")).toHaveText([/^echo hi\n {3}```$/, "help"]);
	await expect(page.locator(".diagnostic")).toHaveCount(0);
});
test("the title comes from a heading and never from a comment in a command", async ({ page }) => {
	await page.goto("/notebook");
	await expect(page.getByRole("textbox").first()).toBeFocused();
	await page.keyboard.type("Some prose");
	await page.keyboard.press("Enter");
	await page.keyboard.press("/");
	await page.getByRole("button", { name: "Shell", exact: true }).click();
	await page.keyboard.type("# set peer");
	await page.keyboard.press("Enter");
	await page.keyboard.type("peer=server");
	await expect.poll(() => saved(page)).toBe("Some prose\n\n```bash client\n# set peer\npeer=server\n```\n\n");
	const file = page.getByRole("button", { name: "File menu" });
	await expect(file).toHaveText(/^Untitled/);
	await page.getByLabel("More options").click();
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export Markdown" }).click();
	expect((await download).suggestedFilename()).toBe("Untitled.unlab.md");
	await page.getByText("Some prose").click();
	await page.keyboard.press("Control+Home");
	await page.keyboard.type("# Lab one");
	await page.keyboard.press("Enter");
	await expect(file).toHaveText(/^Lab one/);
});
test("a press on the words of a paragraph puts the caret among them", async ({ page }) => {
	const words = "packet route switch bridge kernel socket address gateway subnet frame host link probe trace delay. ";
	const paragraph = words.repeat(6).trim();
	const source = `# Doc\n\n${paragraph}\n\n\`\`\`unlab\nhelp\n\`\`\`\n\n## Next\n\n${paragraph}\n`;
	await open(page, "caret", source);
	const areas = page.getByLabel("Write Markdown");
	/** Where `letter` went in the saved source once it is there. */
	const typed = async (letter: string) => {
		await page.keyboard.type(letter);
		await expect.poll(() => saved(page)).toContain(letter);
		return (await saved(page)) ?? "";
	};
	await areas.nth(1).locator("p").click();
	await expect(areas.nth(1)).toBeFocused();
	const first = await typed("Y");
	expect(first.replace("Y", "")).toBe(source);
	expect(first.indexOf("Y")).toBeGreaterThan(source.lastIndexOf(paragraph));
	expect(first.indexOf("Y")).toBeLessThan(source.lastIndexOf(paragraph) + paragraph.length);
	await expect(areas.nth(1)).toContainText("Y");
	// The caret starts in another editable this time.
	await page.getByLabel("Edit command").click();
	await areas.first().locator("p").click();
	const second = await typed("Z");
	expect(second.replace("Z", "")).toBe(first);
	expect(second.indexOf("Z")).toBeGreaterThan(source.indexOf(paragraph));
	expect(second.indexOf("Z")).toBeLessThan(source.indexOf(paragraph) + paragraph.length);
	await expect(areas.first()).toContainText("Z");
});
test("a second tab copies a draft without acquiring the desktop lock", async ({ context, page }) => {
	await open(page, "reproducible");
	const second = await context.newPage();
	await second.goto(page.url());
	await expect(second.getByRole("status")).toContainText("independent copy");
	await expect(second).not.toHaveURL(page.url());
	expect(
		await second.evaluate(async () =>
			(await navigator.locks.query()).held?.some((lock) => lock.name === "unlab.workspace.v1"),
		),
	).toBe(false);
});
test("a tab guards the copy it edits after a save conflict, and frees the draft it left", async ({ context, page }) => {
	await open(page, "reproducible");
	const original = new URL(page.url()).searchParams.get("draft");
	const other = await context.newPage();
	await other.goto("/notebook");
	await other.evaluate((key) => {
		const record = JSON.parse(localStorage.getItem(key) ?? "{}");
		localStorage.setItem(key, JSON.stringify({ ...record, revision: record.revision + 1 }));
	}, `unlab.notebook.v1.${original}`);
	await page.getByLabel("Edit command").nth(1).fill("peer=edited");
	await expect(page.getByRole("status")).toContainText("separate copy");
	await expect(page).not.toHaveURL(new RegExp(`draft=${original}`));
	const opened = async (url: string) => {
		const tab = await context.newPage();
		await tab.goto(url);
		await expect(tab.getByLabel("Edit command").first()).toBeVisible();
		return tab;
	};
	const copy = await opened(page.url());
	await expect(copy.getByRole("status")).toContainText("independent copy");
	await expect(copy).toHaveURL(/draft=/);
	await expect(copy).not.toHaveURL(page.url());
	const ofCopy = await opened(copy.url());
	await expect(ofCopy.getByRole("status")).toContainText("independent copy");
	const left = await opened(`/notebook?draft=${original}`);
	await expect(left.getByLabel("Edit command").nth(1)).toHaveText("peer=server");
	await expect(left.locator(".notice")).toBeEmpty();
	await expect(left).toHaveURL(new RegExp(`draft=${original}`));
});

test("failed local saves retain an exportable document", async ({ page }) => {
	await page.addInitScript(() => {
		Storage.prototype.setItem = () => {
			throw new DOMException("Full", "QuotaExceededError");
		};
	});
	await page.goto("/notebook");
	await page.getByLabel("Write Markdown").fill("# Recovery");
	await expect(page.getByRole("status")).toContainText("Local save failed");
	await page.getByLabel("More options").click();
	const file = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export Markdown" }).click();
	const { readFile } = await import("node:fs/promises");
	expect(await readFile(await (await file).path(), "utf8")).toBe("# Recovery");
});
test("edits discarded after a failed save leave the next document with nothing unsaved", async ({ page }) => {
	await page.addInitScript(() => {
		Storage.prototype.setItem = () => {
			throw new DOMException("Full", "QuotaExceededError");
		};
	});
	const asked: string[] = [];
	page.on("dialog", (d) => {
		asked.push(d.type() === "beforeunload" ? "Leave the page?" : d.message());
		void d.accept();
	});
	await page.goto("/notebook");
	await page.getByLabel("Write Markdown").fill("# Discarded");
	await expect(page.getByRole("status")).toContainText("Local save failed");
	await page.getByRole("button", { name: "File menu" }).click();
	await page.getByRole("button", { name: "New", exact: true }).click();
	await expect(page.getByLabel("Write Markdown")).toHaveText("");
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("Nothing to run");
	await expect(page.locator(".notebook-bar")).toContainText("Local draft");
	const closed = page.waitForEvent("close");
	await page.close({ runBeforeUnload: true });
	await closed;
	expect(asked).toEqual([
		"Replace this document and discard its running machines?",
		"Local save failed. Discard unsaved edits?",
	]);
});
test("the document being left takes no text while the next draft is being locked", async ({ page }) => {
	type Held = { hold?: PromiseWithResolvers<void>; waiting?: boolean };
	await page.addInitScript(() => {
		const request = LockManager.prototype.request;
		const held = window as unknown as Held;
		LockManager.prototype.request = function (this: LockManager, ...args: Parameters<LockManager["request"]>) {
			const { hold } = held;
			if (!hold || !String(args[0]).startsWith("unlab.draft.")) return request.apply(this, args);
			held.waiting = true;
			return hold.promise.then(() => request.apply(this, args));
		} as LockManager["request"];
	});
	await page.goto("/notebook");
	await page.getByLabel("Write Markdown").fill("# Before");
	await expect(page).toHaveURL(/draft=/);
	await page.evaluate(() => {
		(window as unknown as Held).hold = Promise.withResolvers();
	});
	await page.getByRole("button", { name: "File menu" }).click();
	await page.getByRole("button", { name: "New", exact: true }).click();
	await page.waitForFunction(() => (window as unknown as Held).waiting);
	const editor = page.getByLabel("Write Markdown");
	await editor.click({ force: true });
	await page.keyboard.type(" typed late");
	await expect(editor).toHaveText("Before");
	await page.evaluate(() => (window as unknown as Held).hold?.resolve());
	await expect(page).toHaveURL(/\/notebook$/);
	await expect(editor).toHaveText("");
	await editor.click();
	await page.keyboard.type("# After");
	await expect(editor).toHaveText("# After");
	await expect(page).toHaveURL(/draft=/);
	await page.getByRole("button", { name: "File menu" }).click();
	await page.getByRole("button", { name: /· Before$/ }).click();
	await expect(editor).toHaveText("Before");
});
test("invalid and empty documents never pass Verify", async ({ page }) => {
	await page.goto("/notebook");
	for (const [text, expected] of [
		["~~~bas client\ntrue\n~~~", "Nothing to run"],
		["~~~bash client\ntrue", "Close the fence"],
	]) {
		await page.getByLabel("Write Markdown").first().fill(text);
		await page.getByLabel("More options").click();
		await page.getByRole("button", { name: "Verify", exact: true }).click();
		await expect(page.getByRole("status")).toContainText(expected);
	}
});

test("a verifier waiting for terminal input expires and releases its lab", async ({ page }) => {
	test.setTimeout(280000);
	await approve(page);
	await open(page, "reproducible");
	await page.getByLabel("Edit command").nth(1).fill("read answer");
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("2 of 3", { timeout: 60000 });
	await expect(page.locator(".verification summary")).toContainText("Failed", { timeout: 200000 });
	await expect(page.getByRole("status")).toContainText(/timed out|timeout/i);
	expect(
		await page.evaluate(async () =>
			(await navigator.locks.query()).held?.filter((l) => !l.name?.startsWith("unlab.draft.")),
		),
	).toEqual([]);
});

const stubborn = "(trap '' INT; echo started; sleep 6; echo finished)";
test("Interrupt reports once the prompt returns and keeps the output of a job that ignores it", async ({ page }) => {
	await approve(page);
	await open(
		page,
		"interrupts",
		[
			"```unlab\nspawn 1 debian --name client\n```",
			"```bash client\necho started; sleep 30\n```",
			`\`\`\`bash client\n${stubborn}\n\`\`\``,
		].join("\n\n"),
	);
	await page.locator(".run").first().click();
	await expect(page.getByLabel("Run details")).toBeVisible({ timeout: 60000 });
	for (const [i, exit] of [
		[1, 130],
		[2, 0],
	]) {
		const result = page.locator(".feedback").nth(i);
		await page.locator(".run").nth(i).click();
		await expect(result).toContainText("started", { timeout: 30000 });
		await result.getByLabel("Interrupt").click();
		if (exit === 0) {
			await expect(result).toContainText("Interrupt sent");
			await expect(result.getByRole("button", { name: "Interrupt sent" })).toBeDisabled();
			await expect(result.getByRole("button", { name: "Interrupt", exact: true })).toHaveCount(0);
			await expect(result).not.toContainText("Interrupted");
		}
		await expect(result).toContainText(`Interrupted · exit ${exit}`, { timeout: 30000 });
		await expect(result).toContainText(exit === 0 ? "finished" : "started");
		await expect(result).not.toContainText("signal");
	}
});
test("Stop ends Run all at once and leaves an interrupted job to settle", async ({ page }) => {
	await approve(page);
	await open(
		page,
		"stop",
		[
			"```unlab\nspawn 1 debian --name client\n```",
			`\`\`\`bash client\n${stubborn}\n\`\`\``,
			"```bash client\necho later\n```",
		].join("\n\n"),
	);
	await page.getByLabel("Run all").click();
	const result = page.locator(".feedback").nth(1);
	await expect(result).toContainText("started", { timeout: 60000 });
	await page.getByLabel("Stop", { exact: true }).click();
	await expect(page.getByRole("status")).toHaveText("Stopped", { timeout: 2000 });
	await expect(page.getByLabel("Run all")).toBeVisible({ timeout: 2000 });
	await expect(result).toContainText("Interrupt sent");
	await expect(result).toContainText("Interrupted · exit 0", { timeout: 30000 });
	await expect(result).toContainText("finished");
	await expect(page.locator(".result")).toHaveCount(2);
});
test("cancelling Verify does not wait for a job that ignores the interrupt", async ({ page }) => {
	await approve(page);
	await open(
		page,
		"verify-stop",
		["```unlab\nspawn 1 debian --name client\n```", "```bash client\n(trap '' INT; sleep 60)\n```"].join("\n\n"),
	);
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("2 of 2", { timeout: 60000 });
	await page.waitForTimeout(2000);
	await page.getByLabel("Stop verification").click();
	await expect(page.locator(".verification summary")).toContainText("Cancelled", { timeout: 10000 });
});

test("truncated shell output retains failure and permits a subsequent run", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.getByLabel("Edit command").nth(1).fill("printf '%270000s' x; false");
	await page.getByLabel("Run all").click();
	await expect(page.locator(".result").last()).toContainText("Output truncated", { timeout: 90000 });
	await expect(page.locator(".result").last()).toContainText("Failed");
	await expect(page.locator(".result")).toHaveCount(2);
	await page.getByLabel("Edit command").last().fill("echo recovered");
	await page.locator(".run").last().click();
	await expect(page.locator(".result").last()).toContainText("recovered");
});

test("moving a pending command during replay prevents later submissions", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.getByLabel("Edit command").nth(1).fill("echo waiting; sleep 5");
	await page.getByLabel("Run all").click();
	await expect(page.locator(".result").last()).toContainText("waiting", { timeout: 60000 });
	await page.locator(".command").last().hover();
	await page.getByLabel("Cell actions").last().click();
	await page.getByText("Move up", { exact: true }).click();
	await expect(page.getByRole("status")).toContainText("Source changed");
	await expect(page.locator(".result")).toHaveCount(2);
	await expect(page.locator(".result").last()).toContainText("waiting");
});
test("a cell moved while it runs takes its output with it and stays busy", async ({ page }) => {
	await approve(page);
	await open(
		page,
		"moving",
		[
			"```unlab\nspawn 1 debian --name client\n```",
			"```bash client\necho started; sleep 6; echo middle; sleep 6; echo finished\n```",
			"```bash client\necho other\n```",
		].join("\n\n"),
	);
	await page.locator(".run").first().click();
	await expect(page.getByLabel("Run details")).toBeVisible({ timeout: 60000 });
	await page.locator(".run").nth(1).click();
	await expect(page.locator(".feedback").nth(1)).toContainText("started", { timeout: 30000 });
	await page.locator(".command").nth(1).hover();
	await page.getByLabel("Cell actions").nth(1).click();
	await page.getByText("Move down", { exact: true }).click();
	const moved = page.locator(".feedback").nth(2);
	const other = page.locator(".feedback").nth(1);
	await expect(page.getByLabel("Edit command").nth(2)).toContainText("echo started");
	await expect(moved).toContainText("started");
	await expect(other).toBeEmpty();
	// Output that arrives after the move is drawn where the cell now is, while it still runs.
	await expect(moved.locator("pre")).toHaveText(/middle(?![\s\S]*finished)/, { timeout: 15000 });
	await expect(other).toBeEmpty();
	await page.locator(".run").nth(2).click();
	await expect(moved).toContainText("finished", { timeout: 30000 });
	await expect(other).toBeEmpty();
	await moved.getByLabel("Run details").click();
	await expect(page.getByRole("status")).toContainText("Run 2 ·");
});
test("a result stays with its cell when the document has a twin of it and gains a block", async ({ page }) => {
	await approve(page);
	await open(page, "twins", ["Twins.", "```unlab\nls\n```", "```unlab\nls\n```"].join("\n\n"));
	await page.locator(".run").nth(1).click();
	await expect(page.locator(".feedback").nth(1).getByLabel("Run details")).toBeVisible({ timeout: 30000 });
	await page.locator(".paragraph").first().hover();
	await page.getByLabel("Insert block").first().click();
	await page.getByRole("button", { name: "unLAB", exact: true }).click();
	await expect(page.locator(".feedback")).toHaveCount(3);
	await expect(page.locator(".feedback").nth(2).getByLabel("Run details")).toBeVisible();
	await expect(page.locator(".result")).toHaveCount(1);
});
test("Undo brings a deleted cell back with its result", async ({ page }) => {
	await approve(page);
	await open(page, "undelete", ["Keep.", "```unlab\nls\n```", "```unlab\nhelp\n```"].join("\n\n"));
	await page.locator(".run").first().click();
	await expect(page.getByLabel("Run details")).toBeVisible({ timeout: 30000 });
	await page.locator(".command").first().hover();
	await page.getByLabel("Cell actions").first().click();
	await page.getByText("Delete", { exact: true }).click();
	await expect(page.getByLabel("Edit command")).toHaveCount(1);
	await expect(page.locator(".result")).toHaveCount(0);
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(page.getByLabel("Edit command")).toHaveCount(2);
	await expect(page.locator(".feedback").first().getByLabel("Run details")).toBeVisible();
});
test("during Run all, More options watches and exports but leaves the lab and document alone", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.getByLabel("Edit command").nth(1).fill("echo waiting; sleep 8; peer=server");
	await page.getByLabel("Run all").click();
	await expect(page.locator(".result").last()).toContainText("waiting", { timeout: 60000 });
	await page.getByLabel("More options").click();
	await expect(page.getByRole("button", { name: "Verify", exact: true })).toBeVisible();
	for (const name of ["Restart lab", "Restart and run all", "Undo"])
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Topology", exact: true }).click();
	const topology = page.getByRole("complementary", { name: "Topology" });
	await expect(topology).toContainText("client");
	await topology.getByLabel("Minimize").click();
	await expect(page.getByLabel("Restore Topology")).toBeVisible();
	await page.getByLabel("Machines").click();
	await page.getByRole("button", { name: "client:console", exact: true }).click();
	await expect(page.locator(".terminal")).toBeVisible();
	await page.keyboard.press("Enter");
	await page.getByLabel("More options").click();
	const exported = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export Markdown" }).click();
	expect(await readFile(await (await exported).path(), "utf8")).toContain("sleep 8");
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await expect(page.locator("article")).not.toContainText("Earlier state");
});

test("restart during a submission discards old results before reusing a name", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.locator(".run").first().click();
	await expect(page.getByLabel("Run details")).toBeVisible({ timeout: 60000 });
	await page.getByLabel("Edit command").nth(1).fill("echo previous; sleep 60");
	await page.locator(".run").nth(1).click();
	await expect(page.locator(".result").last()).toContainText("previous");
	await page.getByLabel("More options").click();
	await page.getByText("Restart lab", { exact: true }).click();
	await expect(page.locator(".result")).toHaveCount(0);
	await page.getByLabel("Edit command").nth(1).fill("peer=server");
	await page.getByLabel("Run all").click();
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await expect(page.locator(".result")).toHaveCount(3);
	await expect(page.locator("article")).not.toContainText("previous");
});

test("Restart and run all takes the results of the discarded lab off the page", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.getByLabel("Run all").click();
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await expect(page.locator(".result")).toHaveCount(3);
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Restart and run all" }).click();
	await expect(page.locator(".result")).toHaveCount(0);
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await expect(page.locator(".result")).toHaveCount(3);
});
test("an unsupported draft version is left intact", async ({ page }) => {
	await page.goto("/notebook");
	const record = JSON.stringify({ version: 2, id: "future", source: "keep this text" });
	await page.evaluate((value) => localStorage.setItem("unlab.notebook.v1.future", value), record);
	await page.goto("/notebook?draft=future");
	await expect(page.getByRole("status")).toContainText("Unsupported draft format");
	expect(await page.evaluate(() => localStorage.getItem("unlab.notebook.v1.future"))).toBe(record);
});

test.describe("touch authoring", () => {
	test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
	test("insert by touch, type a slash in code, undo and repeat", async ({ page }) => {
		await page.goto("/notebook");
		await page.getByRole("textbox").first().fill("# Touch");
		await page.getByLabel("Insert block").first().tap();
		await page.getByRole("button", { name: "Shell", exact: true }).tap();
		await page.keyboard.type("/bin/true");
		await expect(page.getByLabel("Edit command")).toHaveText("/bin/true");
		await expect.poll(() => saved(page)).toBe("# Touch\n\n```bash client\n/bin/true\n```\n\n");
		for (const left of [1, 0]) {
			await page.getByLabel("More options").focus();
			await page.keyboard.press("Enter");
			await page.getByRole("button", { name: "Undo", exact: true }).press("Enter");
			await expect(page.getByLabel("Edit command")).toHaveCount(left);
		}
		await page.getByLabel("Insert block").first().tap();
		await page.getByRole("button", { name: "unLAB", exact: true }).tap();
		await expect(page.getByLabel("Edit command")).toBeFocused();
		await expect(page.getByRole("heading", { name: "Touch" })).toBeVisible();
		await expect(page.locator(".result")).toHaveCount(0);
	});
});

test("appearance changes retain a terminal, minimized tool and working shell", async ({ page }) => {
	await approve(page);
	await open(page, "reproducible");
	await page.getByLabel("Run all").click();
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await page.getByLabel("More options").click();
	await page.getByText("Topology", { exact: true }).click();
	await page.getByLabel("Minimize").click();
	await page.locator(".command").nth(1).hover();
	await page.getByLabel("Cell actions").nth(1).click();
	await page.getByText("Open terminal").click();
	const terminal = page.locator(".terminal");
	await expect(terminal).toBeVisible();
	const rect = await terminal.boundingBox();
	const code = page.getByLabel("Edit command").nth(1);
	await code.focus();
	await page.keyboard.press("Control+a");
	const selection = () => page.evaluate(() => document.getSelection()?.toString());
	expect(await selection()).toContain("peer=server");
	for (const mode of ["Latte", "Mocha", "System appearance"]) {
		await page.getByLabel("More options").click();
		await page.getByRole("button", { name: mode, exact: true }).click();
		expect(await terminal.boundingBox()).toEqual(rect);
		expect(await selection()).toContain("peer=server");
		await expect(page.getByLabel("Restore Topology")).toBeVisible();
	}
	await page.getByLabel("Restore Topology").click();
	await expect(page.locator(".minimized button")).toHaveCount(0);
	await page.locator(".run").last().click();
	await expect(page.locator(".result").last().locator(".good")).toBeVisible();
});
