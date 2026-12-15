import "./notebook.css";
import { afterEach, expect, test } from "vitest";
import { dialogReviewer, type ReviewRequest } from "./review.ts";
import { parseNotebook } from "./source.ts";

const host = document.createElement("div");
host.className = "unlab-notebook";
document.body.append(host);
afterEach(() => host.replaceChildren());

const request: ReviewRequest = {
	scope: "Run cell",
	origin: "",
	cells: parseNotebook("```unlab\nls\n```"),
};
const panel = () => host.querySelector("dialog");
const press = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click();

test("a review shows what will run in a modal dialog and is approved only by Run", async () => {
	const review = dialogReviewer(host);
	const approved = review(request);
	expect(panel()?.matches(":modal")).toBe(true);
	// Enter must not approve what the reader has yet to read.
	expect(document.activeElement?.getAttribute("aria-label")).toBe("Cancel");
	expect(panel()?.querySelector("pre")?.textContent).toContain("1 runnable · Ignored: none\n\nunlab\nls");
	press("Run reviewed commands");
	expect(await approved).toBe(true);
	expect(panel()).toBeNull();
});

test("a review is declined by Cancel and by closing the dialog, as Escape does", async () => {
	const review = dialogReviewer(host);
	const cancelled = review(request);
	press("Cancel");
	expect(await cancelled).toBe(false);
	const escaped = review(request);
	// The browser closes a modal dialog on Escape with nothing as its return value.
	panel()?.close();
	expect(await escaped).toBe(false);
	expect(panel()).toBeNull();
});

test("a review of any length keeps its buttons in view and scrolls the commands", async () => {
	const review = dialogReviewer(host);
	const code = Array.from({ length: 400 }, (_, i) => `echo line ${i}`).join("\n");
	const declined = review({ ...request, cells: parseNotebook(`\`\`\`sh node1\n${code}\n\`\`\``) });
	const commands = panel()?.querySelector("pre");
	expect(commands?.textContent).toContain("echo line 399");
	expect(commands?.scrollHeight).toBeGreaterThan(commands?.clientHeight ?? 0);
	const run = host.querySelector('[aria-label="Run reviewed commands"]')?.getBoundingClientRect();
	expect(run?.top).toBeGreaterThan(0);
	expect(run?.bottom).toBeLessThanOrEqual(innerHeight);
	panel()?.close();
	expect(await declined).toBe(false);
});
