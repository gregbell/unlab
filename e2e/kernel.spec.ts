import { expect, test } from "@playwright/test";
import { KERNEL } from "../scripts/kernel.ts";
import { chromiumExecutable } from "../test/support/chromium.ts";
import { configuration, openLab, ready, shell, status, typed } from "./lab.ts";

test.use({
	launchOptions: { executablePath: chromiumExecutable(), args: ["--enable-features=WebMCP"] },
});

test("every machine boots the unLAB kernel from the lab's own site, fetched once, and none the package's", async ({
	page,
	context,
}) => {
	const asked: string[] = [];
	context.on("request", (request) => asked.push(new URL(request.url()).pathname));
	await openLab(page);
	await typed(page, "spawn 2 alpine");
	await ready(page, 2, 2);

	expect(asked.filter((path) => /\/assets\/unkernel-[^/]*\.wasm$/.test(path))).toEqual([]);
	expect(asked.filter((path) => path.endsWith("/distros/unlab-kernel.wasm"))).toEqual(["/distros/unlab-kernel.wasm"]);
});

test("a machine spawned with two CPUs has two", async ({ page }) => {
	await openLab(page);
	await typed(page, "spawn 1 alpine --cpus 2");
	await ready(page, 1, 1);
	expect(await shell(page, "node1", "nproc")).toMatchObject({ exitCode: 0, output: "2" });
});

test("a kernel that does not download fails the machine with a sentence that names the kernel", async ({ page }) => {
	await page.route("**/distros/unlab-kernel.wasm", (route) => route.fulfill({ status: 404 }));
	await openLab(page);
	await typed(page, "spawn 1 alpine");
	await status(page, "0 of 1 ready, 1 failed");
	await expect(await configuration(page, "node1")).toContainText(
		`The unLAB kernel ${KERNEL.name} did not download: HTTP 404.`,
	);
});
