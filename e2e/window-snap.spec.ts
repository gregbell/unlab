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

async function bounds(target: Locator) {
	const box = await target.boundingBox();
	if (!box) throw new Error("Missing bounds");
	return box;
}

async function pushRack(page: Page, side: "left" | "right") {
	const area = await bounds(page.locator(".dt-work"));
	const free = await bounds(rack(page));
	const title = await bounds(rack(page).locator(".dt-title"));
	const grab = { x: title.x + title.width / 2, y: title.y + title.height / 2 };
	const pinned = side === "left" ? area.x : area.x + area.width - free.width;
	await page.mouse.move(grab.x, grab.y);
	await page.mouse.down();
	return {
		free,
		pinned,
		down: (by: number) => page.mouse.move(grab.x, grab.y + by, { steps: 5 }),
		push: (past: number, down = 0) =>
			page.mouse.move(grab.x + pinned - free.x + (side === "left" ? -past : past), grab.y + down, { steps: 5 }),
	};
}

/** Drags a side-snapped rack a quarter of the way along its title by 300px towards the middle. */
async function unsnap(page: Page, side: "left" | "right") {
	const half = await bounds(rack(page));
	const title = await bounds(rack(page).locator(".dt-title"));
	const grab = { x: half.x + half.width / 4, y: title.y + title.height / 2 };
	const to = grab.x + (side === "left" ? 300 : -300);
	await page.mouse.move(grab.x, grab.y);
	await page.mouse.down();
	await page.mouse.move(to, grab.y, { steps: 10 });
	await page.mouse.up();
	return to;
}

async function expectFreeUnder(page: Page, pointer: number, free: { width: number; height: number }) {
	const area = await bounds(page.locator(".dt-work"));
	const box = await bounds(rack(page));
	expect(box.width).toBe(free.width);
	expect(box.height).toBe(free.height);
	expect(box.y).toBe(area.y);
	expect(box.x).toBeCloseTo(pointer - free.width / 4, 0);
}

for (const side of ["left", "right"] as const) {
	test(`pushing the rack 24px past the ${side} edge previews and snaps the ${side} half`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const guide = page.locator(".dt-snap");
		const { free, pinned, push } = await pushRack(page, side);
		await push(21);
		await expect(guide).toHaveCount(0);
		expect(await bounds(rack(page))).toEqual({ ...free, x: pinned });
		await push(27);
		await expect(guide).toHaveAttribute("data-side", side);
		const preview = await bounds(guide);
		await page.mouse.up();
		await expect.poll(() => rack(page).boundingBox()).toEqual(preview);
		await expectHalf(page, side);
	});

	test(`backing off a ${side} push before release leaves the rack free and pinned`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const guide = page.locator(".dt-snap");
		const { free, pinned, push } = await pushRack(page, side);
		await push(27);
		await expect(guide).toHaveAttribute("data-side", side);
		await push(10);
		await expect(guide).toHaveCount(0);
		await page.mouse.up();
		await expect(guide).toHaveCount(0);
		expect(await bounds(rack(page))).toEqual({ ...free, x: pinned });
	});

	test(`a ${side}-snapped rack keeps its own size to return to, across a click and a reload`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const free = await bounds(rack(page));
		await snap(page, side);
		await expectFreeUnder(page, await unsnap(page, side), free);
		await snap(page, side);
		const title = await bounds(rack(page).locator(".dt-title b"));
		await page.mouse.move(title.x + 4, title.y + 4);
		await page.mouse.down();
		await page.mouse.move(title.x + 7, title.y + 5);
		await page.mouse.up();
		await expectHalf(page, side);
		await page.reload();
		await expectHalf(page, side);
		await expectFreeUnder(page, await unsnap(page, side), free);
	});
}

/** Stretches the rack's corner to the work area's right side, pins the rack left, and stretches it again. */
async function widenRack(page: Page) {
	const area = await bounds(page.locator(".dt-work"));
	const corner = rack(page).locator('[data-edge="se"]');
	const stretch = async () => move(page, corner, area.x + area.width - 4 - (await bounds(corner)).x, 0);
	await stretch();
	await (await pushRack(page, "left")).push(0);
	await page.mouse.up();
	await stretch();
	expect(await bounds(rack(page))).toMatchObject({ x: area.x, width: area.width });
	return area;
}

for (const drift of [-40, 40]) {
	test(`dragging a full-width rack down with ${drift}px of sideways drift keeps its width`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const area = await widenRack(page);
		const title = await bounds(rack(page).locator(".dt-title"));
		const grab = { x: title.x + title.width / 2, y: title.y + title.height / 2 };
		await page.mouse.move(grab.x, grab.y);
		await page.mouse.down();
		await page.mouse.move(grab.x + drift, grab.y + 200, { steps: 5 });
		await expect(page.locator(".dt-snap")).toHaveCount(0);
		await page.mouse.up();
		await expect(page.locator(".dt-snap")).toHaveCount(0);
		expect(await bounds(rack(page))).toMatchObject({ x: area.x, width: area.width });
	});
}

for (const side of ["left", "right"] as const) {
	test(`a mostly sideways ${side} push that also moves 40px down still snaps the ${side} half`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const { push } = await pushRack(page, side);
		await push(60, 40);
		await expect(page.locator(".dt-snap")).toHaveAttribute("data-side", side);
		await page.mouse.up();
		await expectHalf(page, side);
	});

	test(`dragging the rack 250px down and then 50px past the ${side} side snaps the ${side} half`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const { down, push } = await pushRack(page, side);
		await down(250);
		await expect(page.locator(".dt-snap")).toHaveCount(0);
		await push(50, 250);
		await expect(page.locator(".dt-snap")).toHaveAttribute("data-side", side);
		await page.mouse.up();
		await expectHalf(page, side);
	});

	test(`sliding 150px down along the ${side} side keeps the ${side} preview and snaps the ${side} half`, async ({
		page,
	}) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const guide = page.locator(".dt-snap");
		const { push } = await pushRack(page, side);
		await push(40);
		await expect(guide).toHaveAttribute("data-side", side);
		for (let down = 25; down <= 150; down += 25) {
			await push(40, down);
			await expect(guide, `preview after sliding ${down}px`).toHaveAttribute("data-side", side);
		}
		await page.mouse.up();
		await expectHalf(page, side);
	});

	test(`backing off after sliding along the ${side} side leaves the rack free`, async ({ page }) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Boot 2 machines" }).click();
		const guide = page.locator(".dt-snap");
		const { free, push } = await pushRack(page, side);
		await push(40);
		for (let down = 25; down <= 150; down += 25) await push(40, down);
		await expect(guide).toHaveAttribute("data-side", side);
		await push(10, 150);
		await expect(guide).toHaveCount(0);
		await page.mouse.up();
		await expect(guide).toHaveCount(0);
		expect(await bounds(rack(page))).toMatchObject({ width: free.width, height: free.height });
	});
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
