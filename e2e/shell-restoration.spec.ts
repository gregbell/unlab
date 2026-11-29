import { expect, test } from "@playwright/test";
import { openLab, ready, screen, terminal, typed } from "./lab.ts";

for (const count of [2, 4]) {
	test(`reload gives ${count / 2} surviving shells their own terminal screens`, async ({ page }) => {
		await openLab(page);
		await typed(page, "spawn 1 alpine");
		await ready(page, 1, 1);
		for (let n = 1; n <= count; n++) {
			await typed(page, "sh node1");
			await expect(screen(page, "node1", `sh${n}`)).toContainText("⇒");
		}
		for (let n = 1; n < count; n += 2) {
			await typed(page, `focus node1:sh${n}`);
			await terminal(page, "node1", `sh${n}`)
				.getByRole("button", { name: `Close node1 · terminal ${n}`, exact: true })
				.click();
		}
		if (count === 4) {
			await typed(page, "focus node1:sh4");
			await terminal(page, "node1", "sh4")
				.getByRole("button", { name: "Minimize node1 · terminal 4", exact: true })
				.click();
		}
		await page.reload();
		await ready(page, 1, 1);
		await expect(screen(page, "node1", "sh1")).toContainText("⇒");
		await expect(page.locator('unlab-terminal[session="node1:sh1"]')).toHaveCount(1);
		if (count === 4) {
			await expect(terminal(page, "node1", "sh2")).toBeHidden();
			await page.getByRole("button", { name: "Restore node1 · terminal 2 from dock", exact: true }).click();
			await expect(screen(page, "node1", "sh2")).toContainText("⇒");
			await expect(page.locator('unlab-terminal[session="node1:sh2"]')).toHaveCount(1);
			await terminal(page, "node1", "sh2")
				.getByRole("button", { name: "Close node1 · terminal 2", exact: true })
				.click();
			await typed(page, "focus node1:sh2");
			await expect(screen(page, "node1", "sh2")).toContainText("⇒");
		}
		for (let n = 1; n <= count / 2; n++) {
			await typed(page, `focus node1:sh${n}`);
			await expect(screen(page, "node1", `sh${n}`).getByRole("textbox")).toBeFocused();
			await page.keyboard.type(`echo ownership-$((20 + ${n}))`);
			await page.keyboard.press("Enter");
			await expect(screen(page, "node1", `sh${n}`)).toContainText(`ownership-${20 + n}`);
		}
	});
}

test("secondary shells restore after a slow guest boot", async ({ page }) => {
	await openLab(page);
	await typed(page, "spawn 1 alpine");
	await ready(page, 1, 1);
	for (const n of [1, 2]) {
		await typed(page, "sh node1");
		await expect(screen(page, "node1", `sh${n}`)).toContainText("⇒");
	}
	await terminal(page, "node1", "sh2")
		.getByRole("button", { name: "Minimize node1 · terminal 2", exact: true })
		.click();
	await page.addInitScript(() => {
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		AbortSignal.timeout = (ms) => timeout(ms === 90_000 ? 50 : ms);
	});
	await page.route("**/assets/vm-worker-*.js", async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 250));
		await route.continue();
	});
	await page.reload();
	await ready(page, 1, 1);
	await expect(screen(page, "node1", "sh1")).toContainText("⇒");
	await page.getByRole("button", { name: "Restore node1 · terminal 2 from dock", exact: true }).click();
	await expect(screen(page, "node1", "sh2")).toContainText("⇒");
	for (const n of [1, 2]) {
		await typed(page, `focus node1:sh${n}`);
		await screen(page, "node1", `sh${n}`).click();
		await page.keyboard.type(`echo restored-$((40 + ${n}))`);
		await page.keyboard.press("Enter");
		await expect(screen(page, "node1", `sh${n}`)).toContainText(`restored-${40 + n}`);
		await expect(page.locator(`unlab-terminal[session="node1:sh${n}"]`)).toHaveCount(1);
	}
});
