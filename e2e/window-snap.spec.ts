import { expect, type Locator, type Page, test } from "@playwright/test";

const rack = (page: Page) => page.getByRole("region", { name: "Rack manager" });

async function snap(page: Page, side: "left" | "right") {
	const title = await rack(page).locator(".dt-title b").boundingBox();
	if (!title) throw new Error("Missing rack title");
	await page.mouse.move(title.x + 4, title.y + 4);
	await page.mouse.down();
	await page.mouse.move(side === "left" ? 4 : (page.viewportSize()?.width ?? 1440) - 4, 300, { steps: 5 });
	const guide = page.locator(".dt-snap");
	await expect(guide).toHaveAttribute("data-side", side);
	const preview = await guide.boundingBox();
	await page.mouse.up();
	await expect.poll(() => rack(page).boundingBox()).toEqual(preview);
}

async function expectHalf(page: Page, side: "left" | "right") {
	await expect(async () => {
		const area = await page.locator(".dt-work").boundingBox();
		if (!area) throw new Error("Missing work area");
		expect(await rack(page).boundingBox()).toEqual({
			x: area.x + (side === "right" ? area.width / 2 : 0),
			y: area.y,
			width: area.width / 2,
			height: area.height,
		});
	}).toPass({ timeout: 5000 });
}

async function move(page: Page, target: Locator, dx: number, dy: number) {
	const box = await target.boundingBox();
	if (!box) throw new Error("Missing drag target");
	await page.mouse.move(box.x + 2, box.y + 2);
	await page.mouse.down();
	await page.mouse.move(box.x + 2 + dx, box.y + 2 + dy, { steps: 5 });
	await page.mouse.up();
}

for (const side of ["left", "right"] as const) {
	test(`${side} snap follows the work area through resize, dock, maximize and reload`, async ({ page }) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		await snap(page, side);
		await page.setViewportSize({ width: 1050, height: 760 });
		await expectHalf(page, side);
		await page.getByRole("button", { name: "Lab menu" }).click();
		await page.getByRole("menuitem", { name: "New note", exact: true }).click();
		await page.getByRole("button", { name: "Minimize Note", exact: true }).click();
		await expectHalf(page, side);
		await page.getByRole("button", { name: "Restore Note from dock", exact: true }).click();
		await expectHalf(page, side);
		await page.getByRole("button", { name: "Close Note", exact: true }).click();
		await rack(page).getByRole("button", { name: "Minimize Rack manager", exact: true }).click();
		await page.setViewportSize({ width: 390, height: 844 });
		await page.reload();
		await page.getByRole("button", { name: "Restore Rack manager from dock", exact: true }).click();
		await expectHalf(page, side);
		await snap(page, side);
		await rack(page).getByRole("button", { name: "Maximize Rack manager", exact: true }).click();
		await expect.poll(() => rack(page).boundingBox()).toEqual(await page.locator(".dt-work").boundingBox());
		await rack(page).getByRole("button", { name: "Minimize Rack manager", exact: true }).click();
		await page.getByRole("button", { name: "Restore Rack manager from dock", exact: true }).click();
		await expect.poll(() => rack(page).boundingBox()).toEqual(await page.locator(".dt-work").boundingBox());
		await rack(page).getByRole("button", { name: "Restore Rack manager", exact: true }).click();
		await expectHalf(page, side);
		await page.setViewportSize({ width: 1440, height: 900 });
		await expectHalf(page, side);
	});
}

test("dragging and resizing release a side snap without changing free window bounds", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Boot 2 machines" }).click();
	await snap(page, "left");
	await move(page, rack(page).locator(".dt-title b"), 80, 80);
	const moved = await rack(page).boundingBox();
	await page.setViewportSize({ width: 1200, height: 900 });
	expect(await rack(page).boundingBox()).toEqual(moved);
	await snap(page, "right");
	await move(page, rack(page).locator('[data-edge="w"]'), -40, 0);
	const resized = await rack(page).boundingBox();
	await page.setViewportSize({ width: 1440, height: 900 });
	expect(await rack(page).boundingBox()).toEqual(resized);
	await page.reload();
	await expect.poll(() => rack(page).boundingBox()).toEqual(resized);
	await move(page, rack(page).locator('[data-edge="se"]'), -1200, -1000);
	await expect
		.poll(async () => {
			const box = await rack(page).boundingBox();
			return { width: box?.width, height: box?.height };
		})
		.toEqual({ width: 260, height: 128 });
});

test("a legacy half-width box remains a free window", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Boot 2 machines" }).click();
	await page.addInitScript(() => {
		localStorage.setItem(
			"unlab.desktop.layout.v1",
			JSON.stringify({ items: [{ id: "legacy-rack", kind: "rack", x: 0, y: 0, w: 720, h: 600, z: 1, state: "open" }] }),
		);
	});
	await page.reload();
	await expect(rack(page)).toHaveAttribute("data-window", "legacy-rack");
	await page.setViewportSize({ width: 1050, height: 900 });
	await expect.poll(async () => (await rack(page).boundingBox())?.width).toBe(720);
});
