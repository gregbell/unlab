import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { parseExercise } from "./format.ts";
import "./view.ts";

const source = "https://example.org/exercises/first.md";
const lesson = [
	"# Two machines",
	"```lab setup",
	"spawn 1 lab --name client",
	"```",
	"## Connect",
	"- [x] The link works",
	"",
	"  ```sh client",
	"  true",
	"  ```",
	"",
	"- [x] I read the output",
	"## Continue",
	"[Next](second.md)",
].join("\n");

function open() {
	const view = document.createElement("unlab-exercise");
	const actions = {
		openExercise: vi.fn(async () => {}),
		openManual: vi.fn(),
		runBlock: vi.fn(async () => {}),
		runCheck: vi.fn(async () => ({ passed: true })),
	};
	view.exercise = parseExercise(lesson, source);
	view.actions = actions;
	document.body.append(view);
	return { view, actions };
}
afterEach(() => {
	document.querySelector("unlab-exercise")?.remove();
});

it("previews setup and confirms third-party checks before updating step progress", async () => {
	const { view, actions } = open();
	await view.updateComplete;
	expect(actions.runBlock).not.toHaveBeenCalled();
	expect(actions.runCheck).not.toHaveBeenCalled();
	await expect.element(page.getByText("0 of 1 steps complete")).toBeVisible();
	await page.getByText("Setup", { exact: true }).click();
	await page.getByRole("button", { name: "Run setup", exact: true }).click();
	expect(actions.runBlock).not.toHaveBeenCalled();
	await page.getByRole("button", { name: "Confirm setup" }).click();
	expect(actions.runBlock).toHaveBeenCalledWith("setup", "spawn 1 lab --name client", expect.any(AbortSignal));

	await page.getByRole("button", { name: "Check: The link works" }).click();
	await expect
		.element(page.getByRole("group", { name: "Confirm commands" }).getByText("true", { exact: true }))
		.toBeVisible();
	expect(actions.runCheck).not.toHaveBeenCalled();
	await page.getByRole("button", { name: "Allow checks and check now" }).click();
	expect(actions.runCheck).toHaveBeenCalledOnce();
	await page.getByRole("checkbox", { name: "Mark as passed: I read the output" }).click();
	await expect.element(page.getByText("1 of 1 steps complete")).toBeVisible();
	await expect.element(page.getByRole("checkbox", { name: "Mark as passed: I read the output" })).toBeVisible();
	const heading = view.querySelector('h2[data-heading="connect"]');
	expect(heading?.textContent).toBe("Connect");
	expect(heading?.closest("details")).toBeNull();
});

it("opens a relative Markdown link through the same reader", async () => {
	const { view, actions } = open();
	await view.updateComplete;
	await page.getByRole("link", { name: "Next" }).click();
	expect(actions.openExercise).toHaveBeenCalledWith("https://example.org/exercises/second.md", expect.any(AbortSignal));
});

it("lists each level-two heading in order and opens teardown without running it", async () => {
	const { view, actions } = open();
	view.exercise = parseExercise(
		[lesson, "### Notes", "## Put the lab back", "```lab teardown", "rm client", "```"].join("\n"),
		source,
	);
	await view.updateComplete;
	expect([...view.querySelectorAll("nav ol button")].map((button) => button.lastChild?.textContent?.trim())).toEqual([
		"Connect",
		"Continue",
		"Put the lab back",
	]);
	await page.getByRole("button", { name: "Put the lab back", exact: true }).click();
	expect(view.querySelector(".exercise-lifecycle[open] summary")?.getAttribute("data-heading")).toBe(
		"put-the-lab-back",
	);
	await expect.element(page.getByText("0 of 1 steps complete")).toBeVisible();
	expect(actions.runBlock).not.toHaveBeenCalled();
});

it.each([900, 390])("keeps Source below the scrollable article at %i pixels wide", async (width) => {
	const { view } = open();
	view.style.width = `${width}px`;
	view.style.height = "360px";
	view.exercise = parseExercise(`# Reading\n\n## First\n\n${"A paragraph.\n\n".repeat(32)}## Last\n\nDone.`, source);
	await view.updateComplete;
	const article = view.querySelector("article");
	const footer = view.querySelector("footer");
	if (!article || !footer) throw new Error("Missing reader panes");
	const before = footer.getBoundingClientRect();
	expect(before.bottom).toBe(view.getBoundingClientRect().bottom);
	await page.getByRole("button", { name: "Last", exact: true }).click();
	expect(article.scrollTop).toBeGreaterThan(0);
	expect(footer.getBoundingClientRect().top).toBe(before.top);
	expect(footer.getBoundingClientRect().left).toBe(view.getBoundingClientRect().left);
	expect(footer.querySelector("a")?.href).toBe(source);
});
