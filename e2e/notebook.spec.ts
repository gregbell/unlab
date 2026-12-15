import { expect, type Page, test } from "@playwright/test";

async function open(page: Page, name: string) {
	await page.goto("/notebook");
	await page.getByRole("button", { name: "File menu" }).click();
	const picking = page.waitForEvent("filechooser");
	await page.getByText("Open Markdown…").click();
	await (await picking).setFiles(`test/notebooks/${name}.unlab.md`);
	await expect(page).toHaveURL(/draft=/);
}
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
	await page.reload();
	await expect(page.getByRole("heading", { name: "My network" })).toBeVisible();
	await expect(page.getByLabel("Edit command")).toHaveText("spawn 1 debian --name client");
});
test("working run and Verify use independent Debian guests", async ({ page }) => {
	page.on("dialog", (d) => d.accept());
	await open(page, "reproducible");
	await expect(page.locator(".run")).toHaveCount(3);
	await page.getByLabel("Run all").click();
	await expect(page.getByRole("status")).toContainText("Run all passed", { timeout: 60000 });
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("Verify passed", { timeout: 60000 });
	await page.getByLabel("Cell actions").nth(1).click();
	await page.getByText("Open terminal").click();
	await expect(page.locator(".window")).toBeVisible();
	await page.keyboard.type("peer=router");
	await page.keyboard.press("Enter");
	await page.getByLabel("Minimize").click();
	await page.locator(".run").last().click();
	await expect(page.locator(".result").last()).toContainText("Failed");
});
test("Verify fails when a required assignment was only made manually", async ({ page }) => {
	page.on("dialog", (d) => d.accept());
	await open(page, "terminal-only");
	await page.getByLabel("More options").click();
	await page.getByRole("button", { name: "Verify", exact: true }).click();
	await expect(page.getByRole("status")).toContainText("exit 1", { timeout: 60000 });
});
