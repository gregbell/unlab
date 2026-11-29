import { expect, test } from "@playwright/test";
import { openWithTwoMachines, terminal } from "./lab.ts";

test("rejected layouts restore default consoles while valid closed consoles stay closed", async ({ page }) => {
	await openWithTwoMachines(page);
	await page.addInitScript(() => {
		const layout = new URLSearchParams(location.search).get("layout");
		if (layout === "malformed") localStorage.setItem("unlab.desktop.layout.v1", "{");
		if (layout === "rejected") localStorage.setItem("unlab.desktop.layout.v1", '{"items":[]}');
	});
	for (const layout of ["malformed", "rejected"]) {
		await page.goto(`/?layout=${layout}`);
		await expect(terminal(page, "node1")).toBeVisible();
		await expect(terminal(page, "node2")).toBeVisible();
	}
	await terminal(page, "node1").getByRole("button", { name: "Close node1 · terminal" }).click();
	await terminal(page, "node2").getByRole("button", { name: "Close node2 · terminal" }).click();
	await page.goto("/");
	await expect(terminal(page, "node1")).toHaveCount(0);
	await expect(terminal(page, "node2")).toHaveCount(0);
});
