import { expect, type Locator, type Page } from "@playwright/test";
import { call } from "./webmcp.ts";

/** A fresh lab: empty, with Welcome open. */
export async function openLab(page: Page): Promise<void> {
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Your Linux lab in a tab." })).toBeVisible();
}

/** A fresh lab starts empty; most tests want two ready machines, typed into the bar as a person would. */
export async function openWithTwoMachines(page: Page): Promise<void> {
	await openLab(page);
	await page.keyboard.press("Control+/");
	await expect(page.getByRole("combobox", { name: "Command" })).toBeFocused();
	await page.keyboard.type("spawn 2 alpine");
	await page.keyboard.press("Enter");
	await ready(page, 2, 2);
}

/** The desktop's panel says how many of the machines are ready. */
export async function ready(page: Page, count: number, of: number, timeout = 60_000): Promise<void> {
	await expect(page.getByTitle(`${count} of ${of} machines ready`, { exact: true })).toBeVisible({ timeout });
}

/**
 * `1 of 3 ready, 2 failed`, read from the desktop: its count of the machines
 * that are ready, and as many rows of the Rack manager in each other state.
 */
export async function status(page: Page, said: string, timeout = 60_000): Promise<void> {
	const counted = /^(\d+) of (\d+) ready(?:, (.+))?$/.exec(said);
	if (!counted) throw new Error(`${said} is no count of the machines`);
	const [, count, of, others = ""] = counted;
	await ready(page, Number(count), Number(of), timeout);
	for (const other of others.split(", ").filter(Boolean)) {
		const [, n, state] = /^(\d+) (\w+)$/.exec(other) ?? [];
		const rows = rack(page)
			.locator("[data-machine] small")
			.filter({ hasText: new RegExp(` · ${state}$`) });
		await expect(rows, said).toHaveCount(Number(n), { timeout });
	}
}

export const rack = (page: Page): Locator => page.getByRole("region", { name: "Rack manager" });

/** A machine's row in the Rack manager. Its summary ends in its state while it is not ready. */
export const rackRow = (page: Page, name: string): Locator => rack(page).locator(`[data-machine="${name}"]`);

/** A machine's terminal window, on its console or on one of its shells: `sh1` is `node1 · terminal 1`. */
export const terminal = (page: Page, name: string, shell?: string): Locator =>
	page.getByRole("region", {
		name: shell ? `${name} · terminal ${shell.replace(/^sh/, "")}` : `${name} · terminal`,
		exact: true,
	});

/** What a terminal window shows. */
export const screen = (page: Page, name: string, shell?: string): Locator =>
	terminal(page, name, shell).locator(".wterm");

/** One of the logo menu's items, and one of its submenu's when there is one. */
export async function fromMenu(page: Page, item: string, sub?: string): Promise<void> {
	await page.getByRole("button", { name: "Lab menu" }).click();
	await page.getByRole("menuitem", { name: item, exact: true }).click();
	if (sub) await page.getByRole("menuitem", { name: sub, exact: true }).click();
}

/** A window that a button in the Rack manager opens, or brings to the front when it is open already. */
async function fromRack(page: Page, window: Locator, button: string): Promise<Locator> {
	await fromMenu(page, "Rack manager");
	await rack(page).getByRole("button", { name: button }).click();
	await expect(window).toBeVisible();
	return window;
}

/** A machine's Configuration window, opened from its row in the Rack manager. */
export const configuration = (page: Page, name: string): Promise<Locator> =>
	fromRack(page, page.getByRole("region", { name: `${name} · Configuration`, exact: true }), `Configure ${name}`);

/** A switch's details window, opened from its row in the Rack manager. */
export const switchDetails = (page: Page, name: string): Promise<Locator> =>
	fromRack(page, page.getByRole("region", { name: `${name} · Switch details`, exact: true }), `Inspect ${name}`);

/** A machine's console window, brought to the front from its row in the Rack manager. */
export const consoleOf = (page: Page, name: string): Promise<Locator> =>
	fromRack(page, terminal(page, name), `Open terminal for ${name}`);

/** One switch's capture, in the window that the logo menu opens for it. */
export async function switchCapture(page: Page, on: string): Promise<Locator> {
	const capture = page.locator(`unlab-capture[on-switch="${on}"]`);
	if (!(await capture.isVisible())) await fromMenu(page, "Packet capture", on);
	await expect(capture).toBeVisible();
	return capture;
}

/** The capture of every switch, in the Packet inspector that the logo menu opens. */
export async function inspector(page: Page): Promise<Locator> {
	const window = page.getByRole("region", { name: "Packet inspector", exact: true });
	if (!(await window.isVisible())) await fromMenu(page, "Packet capture", "Packet inspector");
	await expect(window).toBeVisible();
	return window.locator("unlab-capture");
}

/** A switch's MAC address table, in its details window. */
export const macTable = async (page: Page, on: string): Promise<Locator> =>
	(await switchDetails(page, on)).getByRole("table", { name: `MAC address table on ${on}`, exact: true });

/** Each row of a switch's MAC address table as its details window shows it: MAC, port, machine and seen. */
export async function macRows(page: Page, on: string): Promise<string[][]> {
	return (await macTable(page, on))
		.locator("tbody tr")
		.evaluateAll((rows) =>
			rows.map((row) => [...row.querySelectorAll("td")].map((td) => td.textContent?.trim() ?? "")),
		);
}

/** Whose addresses a switch has learned, in its MAC table's order: `node1`, `r1:eth0` for a machine of several NICs, or "" for no machine's. */
export async function learned(page: Page, on: string): Promise<string[]> {
	return (await macRows(page, on)).map(([, , machine]) => (machine === "—" ? "" : (machine ?? "")));
}

/** What a switch's details window says of the frames it has taken in, delivered and flooded since it was added. */
export const countersSaid = async (page: Page, on: string): Promise<Locator> =>
	(await switchDetails(page, on)).locator("dl > div", { hasText: "Frames" }).locator("dd");

/** The same, as numbers. */
export async function counters(page: Page, on: string): Promise<{ in: number; delivered: number; flooded: number }> {
	const said = (await (await countersSaid(page, on)).textContent()) ?? "";
	const [, taken, delivered, flooded] = /^(\d+) in · (\d+) delivered · (\d+) flooded$/.exec(said.trim()) ?? [];
	if (taken === undefined) throw new Error(`${on} says ${said} of its frames`);
	return { in: Number(taken), delivered: Number(delivered), flooded: Number(flooded) };
}

/** What SSH access, opened from the logo menu, says of the link with the CLI. */
export async function linkSaid(page: Page): Promise<Locator> {
	const access = page.getByRole("region", { name: "SSH access", exact: true });
	if (!(await access.isVisible())) await fromMenu(page, "SSH access");
	return access.locator(".dt-guide-status b");
}

/** The agent panel, in the WebMCP window that the logo menu opens or brings to the front. */
export async function agentPanel(page: Page): Promise<Locator> {
	const panel = page.locator("unlab-agent-panel");
	await fromMenu(page, "WebMCP");
	await expect(panel).toBeVisible();
	return panel;
}

/** The switches in the Rack manager, in its order. */
export const switchesListed = (page: Page): Locator => rack(page).locator("[data-switch] .dt-device-name b");

/** A port's row in a switch's details window. */
export const portRow = (details: Locator, port: number): Locator =>
	details.getByRole("row").filter({ has: details.page().getByRole("rowheader", { name: String(port), exact: true }) });

/** A line run from the command bar, as a person would. */
export async function typed(page: Page, line: string): Promise<void> {
	await page.keyboard.press("Control+/");
	await expect(page.getByRole("combobox", { name: "Command" })).toBeFocused();
	await page.keyboard.type(line);
	await page.keyboard.press("Enter");
}

interface Ran {
	readonly exitCode: number | null;
	readonly output: string;
}

/** A line an agent runs in the machine's console. A number is the machine that goes by it. */
export async function shell(page: Page, machine: number | string, script: string): Promise<Ran> {
	const targets = typeof machine === "number" ? `node${machine}` : machine;
	const reply = (await call(page, "shell_exec", { targets, command: script })) as {
		data?: { ran: Ran[] };
		error?: string;
	};
	if (!reply.data) throw new Error(`${targets}: ${script}: ${reply.error}`);
	return reply.data.ran[0];
}

/** One that must succeed, as root. */
export async function root(page: Page, machine: number | string, script: string): Promise<string> {
	const ran = await shell(page, machine, `sudo sh -c '${script}'`);
	expect(ran, script).toMatchObject({ exitCode: 0 });
	return ran.output;
}

/** Crashes an Alpine machine: init runs a program that ends, and a kernel with no init panics. */
export async function crash(page: Page, machine: number | string): Promise<void> {
	const script = "echo ::restart:/bin/false >> /etc/inittab; kill -HUP 1; sleep 1; kill -QUIT 1; sleep 9";
	await shell(page, machine, `sudo sh -c '${script}'`);
}

/** Keeps what the page tells a screen reader, from now on. */
export const listen = (page: Page): Promise<void> =>
	page.evaluate(() => {
		const said: string[] = [];
		const region = document.querySelector("#unlab-announcer");
		if (!region) throw new Error("no announcer");
		new MutationObserver(() => {
			if (region.textContent) said.push(region.textContent);
		}).observe(region, { childList: true, characterData: true, subtree: true });
		Object.assign(window, { said });
	});

/** What the page has told a screen reader since `listen`, one announcement a line. */
export const heard = (page: Page): Promise<string> =>
	page.evaluate(() => (window as unknown as { said: string[] }).said.join("\n"));

/** Whether one ping from the machine is answered, with ping's own options before the address. */
export const reaches = async (page: Page, machine: number | string, address: string, options = "") =>
	(await shell(page, machine, `ping -c 1 -W 1 ${options ? `${options} ` : ""}${address}`)).exitCode === 0;

/** One ARP request for an address that nobody has, from the machine: a single broadcast. Returns what arping said. */
export const askOnce = (page: Page, machine: number, address = "10.88.0.99") =>
	root(page, machine, `arping -c 1 -w 1 -I eth0 ${address}; true`);

/** Keeps what broadcasts the machine's eth0 hears in /tmp/heard, from now on. */
export async function listenBroadcasts(page: Page, machine: number): Promise<void> {
	await root(page, machine, "tcpdump -lnnei eth0 ether broadcast > /tmp/heard 2> /tmp/said < /dev/null &");
	await root(page, machine, "for i in $(seq 100); do grep -q listening /tmp/said && exit 0; sleep 0.1; done; exit 1");
}

/** The capture's rows that a filter keeps, from capture_read, typed as the fields that a spec reads of them. */
export async function readCapture<Row>(page: Page, filter: string): Promise<readonly Row[]> {
	const reply = (await call(page, "capture_read", { filter, limit: 1000 })) as { rows?: Row[]; error?: string };
	if (!reply.rows) throw new Error(`${filter}: ${reply.error}`);
	return reply.rows;
}
