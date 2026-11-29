import { readdirSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";

async function openManual(page: Page) {
	await page.getByRole("button", { name: "Lab menu" }).click();
	await page.getByRole("menuitem", { name: "Manual", exact: true }).click();
	return page.getByRole("region", { name: "Manual", exact: true });
}

test("opening the Manual from Welcome keeps the equipment windows hidden", async ({ page }) => {
	await page.goto("/");
	const rack = page.getByRole("region", { name: "Rack manager", exact: true });
	const topology = page.getByRole("region", { name: "Topology", exact: true });
	await expect(page.getByRole("region", { name: "Welcome to unLAB" })).toBeVisible();
	await expect(rack).toBeHidden();
	await expect(topology).toBeHidden();
	const manual = await openManual(page);
	await expect(manual.getByRole("heading", { name: "Introduction", exact: true })).toBeVisible();
	await expect(rack).toBeHidden();
	await expect(topology).toBeHidden();
	await page.getByRole("button", { name: "Lab menu" }).click();
	await page.getByRole("menuitem", { name: "Rack manager", exact: true }).click();
	await expect(rack).toBeVisible();
	await expect(topology).toBeHidden();
	await openManual(page);
	await expect(rack).toBeVisible();
	await expect(topology).toBeHidden();
});

test("read a chapter, follow the index to a command, and resume from the dock", async ({ page }) => {
	await page.goto("/");
	const manual = await openManual(page);
	const article = manual.locator(".markdown-content");
	const chapters = manual.getByRole("navigation", { name: "Chapters" });
	const outline = manual.getByRole("navigation", { name: "On this page" });
	await expect(article.getByRole("heading", { level: 1 })).toHaveText("Introduction");
	await expect(article.getByRole("link", { name: "Exercises", exact: true })).toHaveAttribute(
		"href",
		"https://github.com/gregbell/unlab/tree/main/docs/exercises/",
	);
	await expect(article.getByRole("link", { name: "Connect two switches", exact: true })).toHaveAttribute(
		"href",
		"https://github.com/gregbell/unlab/blob/main/docs/exercises/connect-two-switches.md",
	);
	await chapters.getByRole("link", { name: "Networks", exact: true }).click();
	await chapters.getByRole("link", { name: "Cable conditions", exact: true }).click();
	const cable = article.getByRole("heading", { name: "Cable conditions", exact: true });
	await expect(cable).toBeInViewport();
	await outline.getByRole("link", { name: "Package gateway", exact: true }).click();
	await expect(article.getByRole("heading", { name: "Package gateway", exact: true })).toBeInViewport();

	await manual.getByRole("link", { name: "Index", exact: true }).click();
	await article.getByRole("link", { name: "--delay", exact: true }).click();
	await expect(article.getByRole("heading", { name: "link: Cut, reconnect, or change cables" })).toBeInViewport();
	await article.getByRole("link", { name: "plug", exact: true }).click();
	await expect(article.getByRole("heading", { name: "plug: Attach or move an interface" })).toBeInViewport();
	await expect(page).toHaveURL("/");

	await manual.getByRole("button", { name: "Minimize Manual" }).click();
	await page.getByRole("button", { name: "Restore Manual from dock" }).click();
	await expect(article.getByRole("heading", { name: "plug: Attach or move an interface" })).toBeInViewport();
	await openManual(page);
	await expect(manual).toHaveCount(1);
	await manual.getByRole("button", { name: "Close Manual" }).click();
	await expect(manual).toHaveCount(0);
});

test("every link into the shipped Manual points to a rendered page and heading", async ({ page }) => {
	await page.goto("/");
	const manual = await openManual(page);
	const chapters = manual.getByRole("navigation", { name: "Chapters" });
	const article = manual.locator(".markdown-content");
	const source = "https://github.com/gregbell/unlab/blob/main/docs/manual/";
	const headings = new Map<string, Set<string>>();
	const links = new Set<string>();

	async function visit(link: Locator) {
		const href = await link.getAttribute("href");
		if (!href) throw new Error("Missing Manual link");
		await link.click();
		const file = href.slice(source.length);
		await expect(manual.getByRole("link", { name: "Edit on GitHub" })).toHaveAttribute(
			"href",
			source.replace("/blob/", "/edit/") + file,
		);
		headings.set(
			file,
			new Set(
				await article
					.locator("[data-heading]")
					.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-heading") ?? "")),
			),
		);
		for (const target of await article
			.locator("a")
			.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href") ?? ""))) {
			if (target.startsWith(source)) links.add(target.slice(source.length));
		}
	}

	const pages = await chapters
		.locator('a[href$=".md"]')
		.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href")));
	for (const href of pages) await visit(chapters.locator(`a[href="${href}"]`));
	await manual.getByRole("link", { name: "Index", exact: true }).click();
	await visit(article.locator('a[href$="/README.md"]'));
	await visit(article.getByRole("link", { name: "style guide", exact: true }));
	expect([...headings.keys()].sort()).toEqual(
		readdirSync("docs/manual")
			.filter((name) => name.endsWith(".md"))
			.sort(),
	);
	for (const target of links) {
		const [file, fragment] = target.split("#");
		expect(headings.has(file), target).toBe(true);
		if (fragment) expect(headings.get(file)?.has(decodeURIComponent(fragment)), target).toBe(true);
	}
});

test("a narrow Manual keeps chapter and section navigation above the text", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	const manual = await openManual(page);
	const chapters = manual.getByRole("combobox", { name: "Chapter", exact: true });
	const section = manual.getByRole("combobox", { name: "On this page" });
	await chapters.selectOption({ label: "Networks" });
	await section.selectOption({ label: "Cable conditions" });
	await expect(manual.getByRole("heading", { name: "Cable conditions", exact: true })).toBeInViewport();
	await chapters.selectOption({ label: "Index" });
	await manual.getByRole("link", { name: "--delay", exact: true }).click();
	await expect(chapters.locator("option:checked")).toHaveText("Networks");
	await expect(section.locator("option:checked")).toHaveText("link: Cut, reconnect, or change cables");
	await expect(manual.getByRole("heading", { name: "link: Cut, reconnect, or change cables" })).toBeInViewport();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
