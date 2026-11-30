import "./desktop.ts";
import type { LitElement } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { conditions } from "../../../test/support/conditions.ts";
import {
	AGENT_IDLE_MS,
	DEFAULT_SWITCH,
	type LabEvent,
	type LabState,
	NOTHING_CARRIED,
	type PortNo,
	type Store,
	selectFocused,
} from "../../model/index.ts";
import {
	addSwitch,
	lab,
	link,
	type Mounted,
	mount,
	ready,
	remove,
	removeSwitch,
	type Step,
	spawn,
	stopped,
	switchNamed,
	tick,
	unmountAll,
} from "../base/testing.ts";

beforeEach(() => page.viewport(1440, 900));
afterEach(() => {
	unmountAll();
	localStorage.clear();
});

const LAYOUT = "unlab.desktop.layout.v1";
const two = () => lab(spawn(2), ready());

const desktop = (state: LabState = two(), liveCommands = false) => mount("unlab-desktop", { state, liveCommands });

const win = (label: string) => document.querySelector<HTMLElement>(`.dt-window[aria-label="${label}"]`);
const shown = (label: string) => {
	const w = win(label);
	return w !== null && !w.hidden;
};
const active = () => document.querySelector<HTMLElement>('.dt-window[data-active="true"]')?.getAttribute("aria-label");
const shownWindows = () =>
	[...document.querySelectorAll<HTMLElement>(".dt-window")]
		.filter((w) => !w.hidden)
		.map((w) => w.getAttribute("aria-label"))
		.sort();
const dock = () =>
	[...document.querySelectorAll<HTMLButtonElement>(".dt-dock button")].map((b) => b.getAttribute("aria-label"));
const titleOf = (label: string) => {
	const title = win(label)?.querySelector<HTMLElement>(".dt-title");
	if (!title) throw new Error(`no ${label} window`);
	return title;
};
const boxOf = (label: string) => {
	const style = win(label)?.style;
	return {
		x: Number.parseFloat(style?.left ?? ""),
		y: Number.parseFloat(style?.top ?? ""),
		w: Number.parseFloat(style?.width ?? ""),
		h: Number.parseFloat(style?.height ?? ""),
	};
};
const zOf = (label: string) => Number(win(label)?.style.zIndex);
const menuItems = (menu: string) =>
	[
		...document.querySelectorAll<HTMLElement>(
			`[role="menu"][aria-label="${menu}"] > [role="menuitem"], [role="menu"][aria-label="${menu}"] > .dt-entry > [role="menuitem"]`,
		),
	].map((item) => item.textContent?.replace("›", "").trim());
const focused = () => document.activeElement?.textContent?.replace("›", "").trim();
const key = (k: string, options: KeyboardEventInit = {}) =>
	(document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...options }));
const arrowDownPrevented = () => {
	const event = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
	(document.activeElement ?? window).dispatchEvent(event);
	return event.defaultPrevented;
};
const pointer = (type: string, target: EventTarget, x: number, y: number, pointerId = 1) =>
	target.dispatchEvent(
		new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId, pointerType: "mouse" }),
	);

/** Presses the title's left end and drags it by (dx, dy), or to (x, y) on the screen. */
async function drag(
	from: Element,
	to: { dx: number; dy: number } | { x: number; y: number },
	settle: () => Promise<void>,
) {
	const r = from.getBoundingClientRect();
	const start = { x: r.left + 40, y: r.top + 8 };
	const end = "dx" in to ? { x: start.x + to.dx, y: start.y + to.dy } : to;
	pointer("pointerdown", from, start.x, start.y);
	pointer("pointermove", window, (start.x + end.x) / 2, (start.y + end.y) / 2);
	pointer("pointermove", window, end.x, end.y);
	await settle();
	pointer("pointerup", window, end.x, end.y);
	await settle();
}

/** Each step as the commands and the runtime send it. */
function send(store: Store, ...steps: Step[]) {
	for (const step of steps)
		for (const event of typeof step === "function" ? step(store.state) : [step])
			(store.dispatchRuntime as (event: LabEvent) => void)(event);
}

const run = (mounted: Mounted<HTMLElement>, line: string, source: "bar" | "button" = "bar") =>
	mounted.services.commands.run(line, source);

describe("batched Lab Commands", () => {
	async function scheduled() {
		const pending: (() => void)[] = [];
		const mounted = await mount("unlab-desktop", {
			state: two(),
			liveCommands: true,
			schedule: (flush) => pending.push(flush),
		});
		return {
			...mounted,
			flush: async () => {
				for (const flush of pending.splice(0)) flush();
				await mounted.settle();
			},
		};
	}
	it("opens capture even when ordinary commands roll over history before the frame", async () => {
		const mounted = await scheduled();
		await run(mounted, "capture switch0");
		for (let i = 0; i < 210; i++) await run(mounted, "ls");
		await mounted.settle();
		expect(shown("Packet inspector")).toBe(false);
		await mounted.flush();
		expect(shown("Packet inspector")).toBe(true);
	});
	it("delivers distinct terminal targets and geometry in completion order", async () => {
		const mounted = await scheduled();
		await run(mounted, "focus node1 --max");
		await run(mounted, "sh node2");
		await run(mounted, "focus node1 --main");
		await mounted.settle();
		expect(win("node1 · terminal")?.dataset.max).toBe("false");
		await mounted.flush();
		expect(win("node1 · terminal")?.dataset.max).toBe("true");
		expect(shown("node2 · terminal 1")).toBe(true);
		expect(active()).toBe("node1 · terminal");
	});
	it("keeps toggle, button, failure and final keyboard semantics across a burst", async () => {
		const mounted = await scheduled();
		await run(mounted, "focus node1 --max");
		await run(mounted, "focus node1 --max");
		await run(mounted, "focus node2 --max", "button");
		await run(mounted, "focus missing --max");
		await run(mounted, "focus node1 --main");
		await run(mounted, "ls");
		await mounted.flush();
		expect(win("node1 · terminal")?.dataset.max).toBe("false");
		expect(win("node2 · terminal")?.dataset.max).toBe("false");
		expect(active()).toBe("node1 · terminal");
		expect(win("node1 · terminal")?.querySelector("unlab-terminal")?.focused).toBe(true);
		expect(win("node2 · terminal")?.querySelector("unlab-terminal")?.focused).toBe(false);
	});
	it("does not reopen a terminal removed before focus completes", async () => {
		const mounted = await scheduled();
		const focusing = run(mounted, "focus node1 --max");
		send(mounted.store, remove(mounted.store.state.rail[0]), stopped(mounted.store.state.rail[0]));
		await focusing;
		await mounted.flush();
		expect(shown("node1 · terminal")).toBe(false);
		expect(mounted.store.state.log.filter((entry) => entry.source === "button")).toEqual([]);
	});
	it("binds concurrent focus requests before another command changes the active session", async () => {
		const mounted = await scheduled();
		await Promise.all([run(mounted, "focus node1 --max"), run(mounted, "sh node1")]);
		await mounted.flush();
		expect(win("node1 · terminal")?.dataset.max).toBe("true");
		expect(win("node1 · terminal 1")?.dataset.max).toBe("false");
		expect(active()).toBe("node1 · terminal 1");
		expect(mounted.store.state.machines.node1?.activeSession).toBe("node1:sh1");
		expect(selectFocused(mounted.store.state)).toBe("node1");
		expect(mounted.store.state.log.map((entry) => entry.source)).toEqual(["bar", "bar"]);
		expect(win("node1 · terminal 1")?.querySelector("unlab-terminal")?.focused).toBe(true);
	});
});

describe("the desktop's windows", () => {
	it("opens an empty lab on Welcome, with Rack manager and Topology behind it and nothing in the dock", async () => {
		await desktop(lab());
		expect(active()).toBe("Welcome to unLAB");
		expect(shownWindows()).toEqual(["Welcome to unLAB"]);
		expect(win("Rack manager")).not.toBeNull();
		expect(win("Topology")).not.toBeNull();
		expect(document.querySelector<HTMLElement>(".dt-dock")?.hidden).toBe(true);
	});

	it("opens a terminal for each machine of a lab with no desktop of its own: two side by side, the rest in the dock", async () => {
		const { store } = await desktop(lab(spawn(3), ready()));
		const front = selectFocused(store.state);
		expect(active()).toBe(`${front} · terminal`);
		const terminals = shownWindows().filter((label) => label?.endsWith("· terminal"));
		expect(terminals).toHaveLength(2);
		expect(dock()).toHaveLength(1);
		expect(dock()[0]).toMatch(/^Restore node\d · terminal from dock$/);
	});

	it("brings a window to the front and makes it active when its title is pressed", async () => {
		const { settle } = await desktop();
		const title = titleOf("Rack manager");
		pointer("pointerdown", title, title.getBoundingClientRect().left + 40, title.getBoundingClientRect().top + 8);
		pointer("pointerup", window, 0, 0);
		await settle();
		expect(active()).toBe("Rack manager");
		const others = [...document.querySelectorAll<HTMLElement>(".dt-window")].filter(
			(w) => w.getAttribute("aria-label") !== "Rack manager",
		);
		expect(Math.max(...others.map((w) => Number(w.style.zIndex)))).toBeLessThan(zOf("Rack manager"));
	});

	it("moves a window by its title, and opens it there again", async () => {
		const { settle } = await desktop();
		const before = boxOf("Rack manager");
		await drag(titleOf("Rack manager"), { dx: 120, dy: 60 }, settle);
		expect(boxOf("Rack manager")).toEqual({ ...before, x: before.x + 120, y: before.y + 60 });
		expect(localStorage.getItem(LAYOUT)).toContain(`"x":${before.x + 120}`);
		unmountAll();
		await desktop();
		expect(boxOf("Rack manager")).toEqual({ ...before, x: before.x + 120, y: before.y + 60 });
	});

	it("resizes a window from its corner", async () => {
		const { settle } = await desktop();
		const before = boxOf("Rack manager");
		const corner = win("Rack manager")?.querySelector('[data-edge="se"]');
		if (!corner) throw new Error("no corner");
		const r = corner.getBoundingClientRect();
		pointer("pointerdown", corner, r.left + 2, r.top + 2);
		pointer("pointermove", window, r.left + 52, r.top + 32);
		pointer("pointerup", window, r.left + 52, r.top + 32);
		await settle();
		expect(boxOf("Rack manager")).toEqual({ ...before, w: before.w + 50, h: before.h + 30 });
	});

	it("keeps a title drag with its initiating pointer through foreign events", async () => {
		const { settle } = await desktop();
		const before = boxOf("Rack manager");
		const title = titleOf("Rack manager");
		const r = title.getBoundingClientRect();
		const x = r.left + 40,
			y = r.top + 8;
		pointer("pointerdown", title, x, y, 1);
		pointer("pointermove", window, x + 30, y + 20, 1);
		pointer("pointerdown", titleOf("Topology"), x + 50, y + 40, 2);
		pointer("pointermove", window, x + 200, y + 150, 2);
		pointer("pointerup", window, x + 200, y + 150, 2);
		pointer("pointercancel", window, x + 200, y + 150, 2);
		await settle();
		expect(boxOf("Rack manager")).toEqual({ ...before, x: before.x + 30, y: before.y + 20 });
		pointer("pointermove", window, x + 60, y + 40, 1);
		pointer("pointerup", window, x + 60, y + 40, 1);
		await settle();
		expect(boxOf("Rack manager")).toEqual({ ...before, x: before.x + 60, y: before.y + 40 });
	});

	it("keeps a title snap out of a foreign resize and its release", async () => {
		const { settle } = await desktop();
		const title = titleOf("Rack manager");
		const r = title.getBoundingClientRect();
		const x = r.left + 40,
			y = r.top + 8;
		pointer("pointerdown", title, x, y, 1);
		pointer("pointermove", window, x, 20, 1);
		await settle();
		expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe("full");
		const topology = boxOf("Topology");
		const corner = win("Topology")?.querySelector('[data-edge="se"]');
		if (!corner) throw new Error("no corner");
		const edge = corner.getBoundingClientRect();
		pointer("pointerdown", corner, edge.left + 2, edge.top + 2, 2);
		pointer("pointermove", window, edge.left + 70, edge.top + 50, 2);
		pointer("pointerup", window, edge.left + 70, edge.top + 50, 2);
		await settle();
		expect(boxOf("Topology")).toEqual(topology);
		expect(win("Topology")?.dataset.max).toBe("false");
		expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe("full");
		pointer("pointerup", window, x, 20, 1);
		await settle();
		expect(win("Rack manager")?.dataset.max).toBe("true");
		expect(win("Topology")?.dataset.max).toBe("false");
		expect(document.querySelector(".dt-snap")).toBeNull();
	});

	it("discards a detached gesture before reconnecting", async () => {
		const { element, settle } = await desktop();
		const parent = element.parentElement;
		if (!parent) throw new Error("no desktop host");
		const before = boxOf("Rack manager");
		const title = titleOf("Rack manager");
		const r = title.getBoundingClientRect();
		const x = r.left + 40,
			y = r.top + 8;
		pointer("pointerdown", title, x, y, 1);
		pointer("pointermove", window, x, 20, 1);
		await settle();
		expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe("full");
		element.remove();
		pointer("pointerup", window, x, 20, 1);
		parent.append(element);
		await settle();
		expect(document.querySelector(".dt-snap")).toBeNull();
		pointer("pointermove", window, x + 100, y + 100, 1);
		pointer("pointerup", window, x + 100, y + 100, 1);
		await settle();
		expect(win("Rack manager")?.dataset.max).toBe("false");
		expect(boxOf("Rack manager")).toEqual({ ...before, x: before.x, y: 0 });
	});

	it("cancels the owning pointer's drag and snap guide", async () => {
		const { settle } = await desktop();
		const title = titleOf("Rack manager");
		const r = title.getBoundingClientRect();
		const x = r.left + 40,
			y = r.top + 8;
		pointer("pointerdown", title, x, y, 1);
		pointer("pointermove", window, x, 20, 1);
		await settle();
		const moved = boxOf("Rack manager");
		expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe("full");
		pointer("pointercancel", window, x, 20, 1);
		await settle();
		expect(document.querySelector(".dt-snap")).toBeNull();
		pointer("pointermove", window, x + 100, y + 100, 1);
		pointer("pointerup", window, x + 100, y + 100, 1);
		await settle();
		expect(boxOf("Rack manager")).toEqual(moved);
		expect(win("Rack manager")?.dataset.max).toBe("false");
	});

	it("maximizes a window dragged to the top of the screen, and fills the left half with one dragged to the left edge", async () => {
		const { settle } = await desktop();
		const title = titleOf("Rack manager");
		const r = title.getBoundingClientRect();
		pointer("pointerdown", title, r.left + 40, r.top + 8);
		pointer("pointermove", window, r.left + 40, 20);
		await settle();
		expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe("full");
		pointer("pointerup", window, r.left + 40, 20);
		await settle();
		expect(win("Rack manager")?.dataset.max).toBe("true");
		expect(document.querySelector(".dt-snap")).toBeNull();

		await userEvent.click(page.getByRole("button", { name: "Restore Rack manager" }));
		await drag(titleOf("Rack manager"), { x: 4, y: 300 }, settle);
		const work = document.querySelector<HTMLElement>(".dt-work");
		if (!work) throw new Error("no work area");
		expect(boxOf("Rack manager")).toEqual({ x: 0, y: 0, w: work.clientWidth / 2, h: work.clientHeight });
	});

	for (const side of ["left", "right"] as const)
		it(`snaps a window pushed 24px past the work area's ${side} side, not one pushed 23px`, async () => {
			const { settle } = await desktop();
			const work = document.querySelector<HTMLElement>(".dt-work");
			if (!work) throw new Error("no work area");
			const before = boxOf("Rack manager");
			const pinned = side === "left" ? 0 : work.clientWidth - before.w;
			const title = titleOf("Rack manager");
			const r = title.getBoundingClientRect();
			const x = r.left + r.width / 2,
				y = r.top + 8;
			const past = (n: number) => x + pinned - before.x + (side === "left" ? -n : n);
			pointer("pointerdown", title, x, y);
			pointer("pointermove", window, past(23), y);
			await settle();
			expect(document.querySelector(".dt-snap")).toBeNull();
			expect(boxOf("Rack manager")).toEqual({ ...before, x: pinned });
			pointer("pointermove", window, past(24), y);
			await settle();
			expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe(side);
			pointer("pointerup", window, past(24), y);
			await settle();
			expect(boxOf("Rack manager")).toEqual({
				x: side === "left" ? 0 : work.clientWidth / 2,
				y: 0,
				w: work.clientWidth / 2,
				h: work.clientHeight,
			});
		});

	it("snaps a window dragged 250px down and then 50px past the work area's left side", async () => {
		const { settle } = await desktop();
		const work = document.querySelector<HTMLElement>(".dt-work");
		if (!work) throw new Error("no work area");
		const before = boxOf("Rack manager");
		const title = titleOf("Rack manager");
		const r = title.getBoundingClientRect();
		const x = r.left + r.width / 2,
			y = r.top + 8;
		pointer("pointerdown", title, x, y);
		pointer("pointermove", window, x, y + 250);
		pointer("pointermove", window, x - before.x - 50, y + 250);
		await settle();
		expect(document.querySelector<HTMLElement>(".dt-snap")?.dataset.side).toBe("left");
		pointer("pointerup", window, x - before.x - 50, y + 250);
		await settle();
		expect(boxOf("Rack manager")).toEqual({ x: 0, y: 0, w: work.clientWidth / 2, h: work.clientHeight });
	});

	for (const drift of [-40, 40])
		it(`moves a full-width window down with ${drift}px of sideways drift without snapping it to a half`, async () => {
			const { settle } = await desktop();
			const work = document.querySelector<HTMLElement>(".dt-work");
			const corner = win("Rack manager")?.querySelector('[data-edge="se"]');
			if (!work || !corner) throw new Error("no work area or corner");
			const c = corner.getBoundingClientRect();
			pointer("pointerdown", corner, c.left + 2, c.top + 2);
			pointer("pointermove", window, c.left + 2 + 2 * work.clientWidth, c.top + 2);
			pointer("pointerup", window, c.left + 2 + 2 * work.clientWidth, c.top + 2);
			await settle();
			expect(boxOf("Rack manager")).toMatchObject({ x: 0, w: work.clientWidth });
			const r = titleOf("Rack manager").getBoundingClientRect();
			const x = r.left + r.width / 2,
				y = r.top + 8;
			pointer("pointerdown", titleOf("Rack manager"), x, y);
			pointer("pointermove", window, x + drift, y + 200);
			await settle();
			expect(document.querySelector(".dt-snap")).toBeNull();
			pointer("pointerup", window, x + drift, y + 200);
			await settle();
			expect(boxOf("Rack manager")).toMatchObject({ x: 0, w: work.clientWidth });
		});

	it("sends a minimized window to the dock, and restores it from there", async () => {
		await desktop();
		await userEvent.click(page.getByRole("button", { name: "Minimize Rack manager" }));
		await expect.poll(() => shown("Rack manager")).toBe(false);
		expect(dock()).toContain("Restore Rack manager from dock");
		await userEvent.click(page.getByRole("button", { name: "Restore Rack manager from dock" }));
		await expect.poll(() => shown("Rack manager")).toBe(true);
		expect(active()).toBe("Rack manager");
		expect(dock()).not.toContain("Restore Rack manager from dock");
	});

	it("maximizes and restores a window from its title's button and by a double-click", async () => {
		const { settle } = await desktop();
		await userEvent.click(page.getByRole("button", { name: "Maximize Rack manager" }));
		expect(win("Rack manager")?.dataset.max).toBe("true");
		titleOf("Rack manager").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
		await settle();
		expect(win("Rack manager")?.dataset.max).toBe("false");
		expect(page.getByRole("button", { name: "Maximize Rack manager" }).element()).toBeTruthy();
	});

	it("hides a closed terminal until it is opened again, and throws a closed note away", async () => {
		const { settle } = await desktop();
		await userEvent.click(page.getByRole("button", { name: "Close node1 · terminal" }));
		expect(shown("node1 · terminal")).toBe(false);
		await userEvent.click(page.getByRole("button", { name: "Open terminal for node1" }));
		expect(shown("node1 · terminal")).toBe(true);
		expect(active()).toBe("node1 · terminal");

		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "New note" }));
		await settle();
		expect(active()).toBe("Note");
		expect(document.activeElement?.getAttribute("aria-label")).toBe("Note text");
		await userEvent.click(page.getByRole("button", { name: "Close Note" }));
		expect(win("Note")).toBeNull();
	});

	it("keeps oversized notes editable and window controls working until a smaller note saves", async () => {
		const { settle } = await desktop();
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "New note" }));
		await userEvent.fill(page.getByRole("textbox", { name: "Note text" }), "saved note");
		const saved = localStorage.getItem(LAYOUT);
		const textarea = document.querySelector<HTMLTextAreaElement>(".dt-notepad");
		if (!textarea) throw new Error("no note");
		const text = "x".repeat(8 * 1024 * 1024);
		textarea.value = text;
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		expect(document.querySelector('[role="alert"]')?.textContent).toContain("Notes and window changes are not saved");
		expect(localStorage.getItem(LAYOUT)).toBe(saved);
		expect(textarea.value).toBe(text);
		const leaving = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(leaving);
		expect(leaving.defaultPrevented).toBe(true);
		await userEvent.click(page.getByRole("button", { name: "Minimize Note", exact: true }));
		await expect.poll(() => shown("Note")).toBe(false);
		await userEvent.click(page.getByRole("button", { name: "Restore Note from dock", exact: true }));
		await expect.poll(() => shown("Note")).toBe(true);
		expect(textarea.value).toBe(text);
		await userEvent.fill(page.getByRole("textbox", { name: "Note text" }), "recovered note");
		await settle();
		expect(document.querySelector('[role="alert"]')).toBeNull();
		const savedLeaving = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(savedLeaving);
		expect(savedLeaving.defaultPrevented).toBe(false);
		unmountAll();
		await desktop();
		expect(document.querySelector<HTMLTextAreaElement>(".dt-notepad")?.value).toBe("recovered note");
	});

	it("retries a denied save without rerendering on each edit and recovers when a note is deleted", async () => {
		const { element, settle } = await desktop();
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "New note" }));
		const saved = localStorage.getItem(LAYOUT);
		const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new DOMException("Storage blocked", "SecurityError");
		});
		try {
			await userEvent.fill(page.getByRole("textbox", { name: "Note text" }), "unsaved text");
			await settle();
			expect(document.querySelector('[role="alert"]')).not.toBeNull();
			const renders = vi.spyOn(element, "render");
			await userEvent.fill(page.getByRole("textbox", { name: "Note text" }), "still unsaved text");
			await settle();
			expect(renders).not.toHaveBeenCalled();
			renders.mockRestore();
			await userEvent.click(page.getByRole("button", { name: "Retry save" }));
			expect(localStorage.getItem(LAYOUT)).toBe(saved);
			await userEvent.click(page.getByRole("button", { name: "Close Rack manager" }));
			expect(shown("Rack manager")).toBe(false);
		} finally {
			setItem.mockRestore();
		}
		await userEvent.click(page.getByRole("button", { name: "Retry save" }));
		await settle();
		expect(document.querySelector('[role="alert"]')).toBeNull();
		expect(localStorage.getItem(LAYOUT)).toContain("still unsaved text");
		const textarea = document.querySelector<HTMLTextAreaElement>(".dt-notepad");
		if (!textarea) throw new Error("no note");
		textarea.value = "x".repeat(8 * 1024 * 1024);
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		expect(document.querySelector('[role="alert"]')).not.toBeNull();
		await userEvent.click(page.getByRole("button", { name: "Close Note" }));
		await settle();
		expect(win("Note")).toBeNull();
		expect(document.querySelector('[role="alert"]')).toBeNull();
		unmountAll();
		await desktop();
		expect(win("Note")).toBeNull();
	});

	it("opens the desktop when layout reads and writes are denied", async () => {
		const read = Storage.prototype.getItem;
		const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
			if (key === LAYOUT) throw new DOMException("Storage blocked", "SecurityError");
			return read.call(this, key);
		});
		const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new DOMException("Storage blocked", "SecurityError");
		});
		try {
			await desktop();
			expect(shown("node1 · terminal")).toBe(true);
			expect(document.querySelector('[role="alert"]')).not.toBeNull();
			await userEvent.click(page.getByRole("button", { name: "Close node1 · terminal" }));
			expect(shown("node1 · terminal")).toBe(false);
		} finally {
			getItem.mockRestore();
			setItem.mockRestore();
		}
		await userEvent.click(page.getByRole("button", { name: "Retry save" }));
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});

	it.each([
		["missing", null],
		["malformed", "{"],
		["rejected", '{"items":[]}'],
	])("opens default consoles for a %s saved layout", async (_case, saved) => {
		if (saved !== null) localStorage.setItem(LAYOUT, saved);
		await desktop();
		expect(shownWindows()).toContain("node1 · terminal");
		expect(shownWindows()).toContain("node2 · terminal");
	});

	it("keeps intentionally closed consoles from a valid saved layout closed", async () => {
		await desktop();
		await userEvent.click(page.getByRole("button", { name: "Close node1 · terminal" }));
		await userEvent.click(page.getByRole("button", { name: "Close node2 · terminal" }));
		unmountAll();
		await desktop();
		expect(shown("node1 · terminal")).toBe(false);
		expect(shown("node2 · terminal")).toBe(false);
	});

	it("keeps a closed console closed on reconnect when saving is denied", async () => {
		const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new DOMException("Storage blocked", "SecurityError");
		});
		try {
			const { element, settle } = await desktop();
			await userEvent.click(page.getByRole("button", { name: "Close node1 · terminal" }));
			const parent = element.parentElement;
			if (!parent) throw new Error("no desktop host");
			element.remove();
			parent.append(element);
			await settle();
			expect(shown("node1 · terminal")).toBe(false);
			expect(shown("node2 · terminal")).toBe(true);
		} finally {
			setItem.mockRestore();
		}
		await userEvent.click(page.getByRole("button", { name: "Retry save" }));
		unmountAll();
		await desktop();
		expect(shown("node1 · terminal")).toBe(false);
		expect(shown("node2 · terminal")).toBe(true);
	});

	it("says how many machines there are and what they are given in the status bar", async () => {
		await desktop();
		const status = document.querySelector('[aria-label="Lab status"]');
		expect(status?.textContent?.replace(/\s+/g, " ").trim()).toMatch(/^2 machines\d+ vCPU\d+ MiB0 pkt\/s$/);
	});
});

describe("the lab menu", () => {
	it("lists what the lab can open, and moves through it with the arrow keys", async () => {
		await desktop();
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		expect(menuItems("Lab menu")).toEqual([
			"Rack manager",
			"Topology",
			"Add machines…",
			"Add switch…",
			"Patch cable…",
			"New terminal",
			"Packet capture",
			"New note",
			"WebMCP",
			"SSH access",
			"Manual",
			"About unLAB",
		]);
		await expect.poll(focused).toBe("Rack manager");
		key("ArrowDown");
		expect(focused()).toBe("Topology");
		key("End");
		expect(focused()).toBe("About unLAB");
		key("ArrowDown");
		expect(focused()).toBe("Rack manager");
		key("Home");
		key("ArrowUp");
		expect(focused()).toBe("About unLAB");
	});

	it("opens New terminal's machines to the right, goes back with the left arrow, and closes on Escape", async () => {
		await desktop();
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await expect.poll(focused).toBe("Rack manager");
		for (let i = 0; i < 5; i++) key("ArrowDown");
		expect(focused()).toBe("New terminal");
		key("ArrowRight");
		await expect.poll(() => menuItems("New terminal")).toEqual(["node1", "node2"]);
		await expect.poll(focused).toBe("node1");
		key("ArrowLeft");
		await expect.poll(() => menuItems("New terminal")).toEqual([]);
		expect(focused()).toBe("New terminal");
		key("Escape");
		await expect.poll(() => document.querySelector('[role="menu"][aria-label="Lab menu"]')).toBeNull();
		expect(document.activeElement?.getAttribute("aria-label")).toBe("Lab menu");
	});

	it("opens a switch's capture from Packet capture", async () => {
		await desktop(lab(addSwitch(switchNamed("lan")), spawn(1), ready()));
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "Packet capture" }));
		expect(menuItems("Packet capture")).toEqual(["Packet inspector", "switch0", "lan"]);
		await userEvent.click(page.getByRole("menuitem", { name: "lan" }));
		expect(active()).toBe("Capture · lan");
		expect(document.querySelector('[role="menu"][aria-label="Lab menu"]')).toBeNull();
	});

	it("closes when something outside it is pressed", async () => {
		await desktop();
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		expect(document.querySelector('[role="menu"][aria-label="Lab menu"]')).not.toBeNull();
		await userEvent.click(titleOf("Rack manager"));
		expect(document.querySelector('[role="menu"][aria-label="Lab menu"]')).toBeNull();
	});

	it("adds a switch from its form and shows Rack manager", async () => {
		const mounted = await desktop();
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "Add switch…" }));
		expect(active()).toBe("Add switch");
		await userEvent.fill(page.getByRole("textbox", { name: "Switch name" }), "lan");
		await userEvent.click(page.getByRole("button", { name: "Add switch" }));
		await mounted.settle();
		expect(mounted.runs.at(-1)).toEqual({ line: "mkswitch lan", source: "button" });
		expect(win("Add switch")).toBeNull();
		expect(active()).toBe("Rack manager");
	});

	it("says why a line a window ran failed", async () => {
		const mounted = await desktop(two(), true);
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "Add switch…" }));
		await userEvent.fill(page.getByRole("textbox", { name: "Switch name" }), "switch0");
		await userEvent.click(page.getByRole("button", { name: "Add switch" }));
		await mounted.settle();
		await expect.poll(() => document.querySelector('.dt-toast[role="status"]')?.textContent).toBeTruthy();
		expect(shown("Add switch")).toBe(true);
	});
});

describe("the context menus", () => {
	const contextOn = async (target: Element) => {
		const r = target.getBoundingClientRect();
		target.dispatchEvent(
			new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 5 }),
		);
		await new Promise(requestAnimationFrame);
	};
	const row = (name: string) => {
		const found = document.querySelector(`.dt-row[data-machine="${name}"], .dt-row[data-switch="${name}"]`);
		if (!found) throw new Error(`no ${name} row`);
		return found.querySelector(".dt-device") ?? found;
	};

	it("offers a machine's actions, moves through them by key, and asks in the bar before deleting it", async () => {
		const mounted = await desktop();
		await contextOn(row("node1"));
		expect(menuItems("node1 actions")).toEqual([
			"Configuration",
			"Open terminal",
			"New terminal",
			"Ping node2",
			"Reboot",
			"Power off",
			"Delete VM…",
		]);
		await expect.poll(focused).toBe("Configuration");
		key("ArrowDown");
		expect(focused()).toBe("Open terminal");
		key("End");
		expect(focused()).toBe("Delete VM…");
		key("Home");
		expect(focused()).toBe("Configuration");
		key("End");
		(document.activeElement as HTMLElement).click();
		await mounted.settle();
		expect(mounted.confirms).toEqual(["rm node1"]);
		expect(document.querySelector(".dt-context")).toBeNull();
	});

	it("closes on Escape and gives focus back to what it opened on", async () => {
		await desktop();
		const device = row("node1");
		await contextOn(device);
		await expect.poll(focused).toBe("Configuration");
		key("Escape");
		await expect.poll(() => document.querySelector(".dt-context")).toBeNull();
		expect(document.activeElement).toBe(device);
	});

	it("offers a switch's actions, and keeps the default switch", async () => {
		await desktop();
		await contextOn(row("switch0"));
		expect(menuItems("switch0 actions")).toEqual(["Switch details", "Open capture", "Patch cable…", "Delete switch…"]);
		expect(page.getByRole("menuitem", { name: "Delete switch…" }).element()).toHaveProperty("disabled", true);
		await userEvent.click(page.getByRole("menuitem", { name: "Switch details" }));
		expect(active()).toBe("switch0 · Switch details");
	});

	it("releases keys when an open machine menu loses its machine", async () => {
		const { store, settle } = await desktop();
		await contextOn(row("node1"));
		expect(arrowDownPrevented()).toBe(true);
		send(store, remove(store.state.rail[0]), stopped(store.state.rail[0]));
		await settle();
		expect(document.querySelector(".dt-context")).toBeNull();
		expect(arrowDownPrevented()).toBe(false);
	});

	it("releases keys when an open switch menu loses its switch", async () => {
		const { store, settle } = await desktop(lab(addSwitch(switchNamed("lan"))));
		await contextOn(row("lan"));
		expect(arrowDownPrevented()).toBe(true);
		send(store, removeSwitch(switchNamed("lan")));
		await settle();
		expect(document.querySelector(".dt-context")).toBeNull();
		expect(arrowDownPrevented()).toBe(false);
	});

	it("releases keys when an open window menu loses its window", async () => {
		const { store, settle } = await desktop();
		await contextOn(titleOf("node1 · terminal"));
		expect(arrowDownPrevented()).toBe(true);
		send(store, remove(store.state.rail[0]), stopped(store.state.rail[0]));
		await settle();
		expect(document.querySelector(".dt-context")).toBeNull();
		expect(arrowDownPrevented()).toBe(false);
	});

	it("releases keys when an open utility window menu loses its window", async () => {
		const { store, settle } = await desktop();
		store.dispatchUi({ type: "ui/agent-panel", open: true });
		await settle();
		await contextOn(titleOf("WebMCP"));
		expect(arrowDownPrevented()).toBe(true);
		store.dispatchUi({ type: "ui/agent-panel", open: false });
		await settle();
		expect(document.querySelector(".dt-context")).toBeNull();
		expect(arrowDownPrevented()).toBe(false);
	});

	it("offers a window's actions on its title", async () => {
		await desktop();
		await contextOn(titleOf("Rack manager"));
		expect(menuItems("Rack manager actions")).toEqual(["Maximize", "Minimize", "Close window"]);
		expect(active()).toBe("Rack manager");
		await userEvent.click(page.getByRole("menuitem", { name: "Maximize" }));
		expect(win("Rack manager")?.dataset.max).toBe("true");
	});

	it("offers the desktop's actions on the desktop, with New terminal's machines to the side", async () => {
		await desktop();
		const work = document.querySelector(".dt-work");
		if (!work) throw new Error("no work area");
		await contextOn(work);
		expect(menuItems("Desktop actions")).toEqual(["Rack manager", "Topology", "Add machines…", "New terminal"]);
		for (let i = 0; i < 3; i++) key("ArrowDown");
		expect(focused()).toBe("New terminal");
		key("ArrowRight");
		await expect.poll(() => menuItems("New terminal")).toEqual(["node1", "node2"]);
		await expect.poll(focused).toBe("node1");
		key("ArrowLeft");
		await expect.poll(() => menuItems("New terminal")).toEqual([]);
		expect(focused()).toBe("New terminal");
	});

	it("opens on Shift+F10 at what has focus", async () => {
		await desktop();
		const device = row("node2");
		(device as HTMLElement).focus();
		key("F10", { shiftKey: true });
		await expect.poll(() => menuItems("node2 actions")).toContain("Configuration");
	});

	it("opens and closes from a window's More actions button", async () => {
		await desktop();
		await userEvent.click(row("node1"));
		expect(active()).toBe("node1 · Configuration");
		const more = page.getByRole("button", { name: "More actions for node1" });
		await userEvent.click(more);
		expect(menuItems("node1 actions")).toEqual([
			"Open terminal",
			"New terminal",
			"Ping node2",
			"Reboot",
			"Power off",
			"Delete VM…",
		]);
		expect(more.element().getAttribute("aria-expanded")).toBe("true");
		(more.element() as HTMLElement).click();
		await new Promise(requestAnimationFrame);
		expect(document.querySelector(".dt-context")).toBeNull();
	});
});

describe("Rack manager's Add menu", () => {
	it("opens on Add, closes on Escape or a press outside, and opens what is chosen", async () => {
		await desktop();
		const add = page.getByRole("button", { name: "Add" });
		await userEvent.click(add);
		const items = () => [...document.querySelectorAll(".dt-rack-actions .dt-menu button")].map((b) => b.textContent);
		expect(items()).toEqual(["Add machines…", "Add switch…", "Patch cable…"]);
		expect(add.element().getAttribute("aria-expanded")).toBe("true");
		key("Escape");
		await expect.poll(items).toEqual([]);
		await userEvent.click(add);
		await userEvent.click(titleOf("Topology"));
		expect(items()).toEqual([]);
		await userEvent.click(add);
		await userEvent.click(page.getByRole("button", { name: "Patch cable…" }));
		expect(active()).toBe("Patch cable");
		expect(items()).toEqual([]);
	});
});

describe("the desktop as the lab changes", () => {
	it("brings the focused machine's terminal to the front after focus from the bar, and maximizes it with --max", async () => {
		const mounted = await desktop(two(), true);
		await userEvent.click(titleOf("Rack manager"));
		expect(active()).toBe("Rack manager");
		await run(mounted, "focus node2");
		await mounted.settle();
		expect(active()).toBe("node2 · terminal");
		expect(win("node2 · terminal")?.dataset.max).toBe("false");
		await userEvent.click(titleOf("Rack manager"));
		await run(mounted, "focus node2 --max");
		await mounted.settle();
		expect(active()).toBe("node2 · terminal");
		expect(win("node2 · terminal")?.dataset.max).toBe("true");
	});

	it("leaves the windows as they are after a focus that a button ran", async () => {
		const mounted = await desktop(two(), true);
		await userEvent.click(titleOf("Rack manager"));
		await run(mounted, "focus node2", "button");
		await mounted.settle();
		expect(active()).toBe("Rack manager");
	});

	it("opens the Packet inspector after capture", async () => {
		const mounted = await desktop(two(), true);
		expect(win("Packet inspector")).toBeNull();
		await run(mounted, "capture node1");
		await mounted.settle();
		expect(active()).toBe("Packet inspector");
	});

	it("opens a terminal on the shell that New terminal opened", async () => {
		const mounted = await desktop(two(), true);
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "New terminal" }));
		await userEvent.click(page.getByRole("menuitem", { name: "node1" }));
		await expect.poll(active).toBe("node1 · terminal 1");
		expect(mounted.runs).toContainEqual({ line: "sh node1", source: "button" });
		expect(shown("node1 · terminal")).toBe(true);
	});

	it("closes Welcome for the first machine, and opens it again once the last is gone", async () => {
		const { store, settle } = await desktop(lab());
		send(store, spawn(1));
		await settle();
		expect(win("Welcome to unLAB")).toBeNull();
		expect(active()).toBe("node1 · terminal");
		send(store, remove(...store.state.rail), stopped(store.state.rail[0]));
		await settle();
		await expect.poll(() => shown("Welcome to unLAB")).toBe(true);
	});

	it("opens Add machines for the spawn view, and closing it goes back to the lab", async () => {
		const { store, settle } = await desktop();
		store.dispatchUi({ type: "ui/view", view: "spawn" });
		await settle();
		expect(active()).toBe("Add machines");
		await userEvent.click(page.getByRole("button", { name: "Close Add machines" }));
		await settle();
		expect(store.state.view).toBe("lab");
		expect(win("Add machines")).toBeNull();
	});

	it("opens WebMCP with the agent panel, and closing it closes the panel", async () => {
		const { store, settle } = await desktop();
		store.dispatchUi({ type: "ui/agent-panel", open: true });
		await settle();
		expect(active()).toBe("WebMCP");
		await userEvent.click(page.getByRole("button", { name: "Close WebMCP" }));
		await settle();
		expect(store.state.agentPanel).toBe(false);
		expect(win("WebMCP")).toBeNull();
	});
});

describe("an idle lab", () => {
	it("draws nothing again as its clock ticks, though the status bar counts packets each second", async () => {
		const { store, settle } = await desktop();
		const node1 = document.querySelector<HTMLElement>('.dt-row[data-machine="node1"] .dt-device');
		if (!node1) throw new Error("no node1 row");
		await userEvent.click(node1);
		expect(active()).toBe("node1 · Configuration");
		const parts = [
			"unlab-desktop",
			"unlab-topology",
			"unlab-command-bar",
			"unlab-share-ssh",
			"unlab-rack",
			"unlab-machine-config",
		].map((tag) => {
			const element = document.querySelector<LitElement>(tag);
			if (!element) throw new Error(`no ${tag}`);
			return vi.spyOn(element, "render");
		});
		const renders = () => parts.map((render) => render.mock.calls.length);
		for (let i = 0; i < 3; i++) {
			send(store, tick(store.state.now + 1000));
			await settle();
		}
		await new Promise((done) => setTimeout(done, 1200));
		await settle();
		expect(renders()).toEqual([0, 0, 0, 0, 0, 0]);
		send(store, link("down", "node1"));
		await settle();
		expect(renders()[1]).toBeGreaterThan(0);
	});
});

describe("windows that show what the lab does not keep", () => {
	it("count again each second what a cable with conditions has carried, in Switch details", async () => {
		const impaired: LabEvent = {
			type: "cmd/conditions",
			changes: [{ port: { switch: DEFAULT_SWITCH, port: 1 as PortNo }, conditions: conditions({ delay: 50 }) }],
		};
		const mounted = await desktop(lab(spawn(2), ready(), impaired));
		mounted.carried.set("switch0:1", { ...NOTHING_CARRIED, delivered: 3 });
		const device = document.querySelector<HTMLElement>('.dt-row[data-switch="switch0"] .dt-device');
		if (!device) throw new Error("no switch0 row");
		await userEvent.click(device);
		const carried = () =>
			[...document.querySelectorAll('[aria-label="Ports on switch0"] td')].find((cell) =>
				cell.textContent?.includes("delivered"),
			)?.textContent;
		await expect.poll(carried).toBe("delay 50 ms · 3 delivered · 0 dropped");
		mounted.carried.set("switch0:1", { ...NOTHING_CARRIED, delivered: 7 });
		await expect.poll(carried, { timeout: 2500 }).toBe("delay 50 ms · 7 delivered · 0 dropped");
	});

	it("say in SSH access that an agent works through the CLI, until it has been idle a while", async () => {
		const { store, settle } = await desktop();
		store.dispatchLink({ type: "cli/link", cli: { kind: "linked" } });
		store.dispatchAgent({
			type: "agent/call",
			call: {
				id: 1,
				tool: "machines_list",
				line: "ls",
				status: "done",
				preview: null,
				actionLabel: null,
				result: null,
				at: store.state.now,
				via: "cli",
			},
		});
		await userEvent.click(page.getByRole("button", { name: "Lab menu" }));
		await userEvent.click(page.getByRole("menuitem", { name: "SSH access" }));
		await settle();
		const status = () => document.querySelector(".dt-guide-status b")?.textContent;
		expect(status()).toBe("cli: linked, agent active");
		send(store, tick(store.state.now + AGENT_IDLE_MS + 1000));
		await expect.poll(status).toBe("cli: linked");
	});
});
