import { expect, test } from "@playwright/test";
import { chromiumExecutable } from "../test/support/chromium.ts";
import { fromMenu, openLab } from "./lab.ts";
import { call } from "./webmcp.ts";

test.use({ launchOptions: { executablePath: chromiumExecutable(), args: ["--enable-features=WebMCP"] } });

const source = "https://github.com/gregbell/unlab/blob/main/docs/exercises/check.md";
const raw = "https://raw.githubusercontent.com/gregbell/unlab/main/docs/exercises/";
const exercise = [
	"# Check the cable",
	"[Cables](../manual/networks.md#cutting-and-removing-cables)",
	"```lab setup",
	"spawn 1 lab --name client",
	"link down client",
	"```",
	"## Inspect the cable",
	"- [ ] The cable is cut",
	"",
	"  ```lab",
	"  topology",
	"  ```",
	"",
	"  ```text expect",
	"  …client · cut",
	"  ```",
	"",
	"- [ ] Check the hostname",
	"",
	"  ```sh client",
	"  hostname",
	"  ```",
	"",
	"  ```text expect",
	"  client",
	"  ```",
	"",
	"## Put the lab back",
	"```lab teardown",
	"rm client",
	"```",
].join("\n");

test("a shared exercise opens inert, runs checks and confirms removal", async ({ page }) => {
	await page.route(`${raw}check.md`, (route) => route.fulfill({ body: exercise, contentType: "text/plain" }));
	await page.goto(`/?exercise=${encodeURIComponent(source)}`);
	const reader = page.getByRole("region", { name: "Exercise · Check the cable", exact: true });
	await expect(reader).toBeVisible();
	await expect(page.getByTitle("0 of 0 machines ready", { exact: true })).toBeVisible();
	await reader.getByText("Setup", { exact: true }).click();
	await reader.getByRole("button", { name: "Run setup" }).click();
	await reader.getByRole("button", { name: "Confirm setup" }).click();
	await expect(reader.locator(".exercise-lifecycle").first()).toContainText("Complete", { timeout: 60000 });
	await reader.getByRole("button", { name: "Check: The cable is cut" }).click();
	await reader.getByRole("button", { name: "Check: Check the hostname" }).click();
	await expect(reader.getByText("1 of 1 steps complete")).toBeVisible();
	await reader.getByRole("link", { name: "Cables" }).click();
	const manual = page.getByRole("region", { name: "Manual", exact: true });
	await expect(manual.getByRole("heading", { name: "Cutting and removing cables" })).toBeInViewport();
	await manual.getByRole("button", { name: "Close Manual" }).click();
	await reader.locator("summary").filter({ hasText: "Put the lab back" }).click();
	await reader.getByRole("article").getByRole("button", { name: "Put the lab back" }).click();
	page.once("dialog", async (dialog) => {
		expect(dialog.message()).toContain("client");
		await dialog.accept();
	});
	await reader.getByRole("button", { name: "Confirm teardown" }).click();
	await expect(reader.locator(".exercise-lifecycle").last()).toContainText("Complete");
});

test("exercise_open returns the document and a chapter link reuses the window", async ({ page }) => {
	await page.route(`${raw}check.md`, (route) => route.fulfill({ body: "# First\n\n[Next](next.md)" }));
	await page.route(`${raw}next.md`, (route) => route.fulfill({ body: "# Second\n\n## Read\n\nDone." }));
	await openLab(page);
	await fromMenu(page, "WebMCP");
	await page.getByRole("combobox", { name: "Policy for exercise_open" }).selectOption("run");
	expect(await call(page, "exercise_open", { url: source })).toMatchObject({ data: { title: "First", steps: [] } });
	await page.getByRole("link", { name: "Next", exact: true }).click();
	await expect(page.locator("unlab-exercise")).toHaveCount(1);
	await expect(page.locator("unlab-exercise h1")).toHaveText("Second");
});

test("a failed fetch reports the requested URL and HTTP status in the bar", async ({ page }) => {
	await page.route(`${raw}check.md`, (route) => route.fulfill({ status: 404, body: "missing" }));
	await page.goto(`/?exercise=${encodeURIComponent(source)}`);
	await expect(page.locator("unlab-command-bar")).toContainText("404");
	await expect(page.locator("unlab-command-bar")).toContainText(source);
	await expect(page.locator("unlab-exercise")).toHaveCount(0);
});
