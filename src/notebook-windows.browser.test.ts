import { afterEach, expect, test } from "vitest";
import type { SessionId } from "./model/index.ts";
import type { NotebookLab } from "./notebook-lab.ts";
import { windows } from "./notebook-windows.ts";

const session = "client:console" as SessionId;
const layer = document.createElement("div");
document.body.append(layer);
afterEach(() => layer.replaceChildren());

/** A lab whose one terminal mounts as `mount` says. The windows read only the screens of a lab. */
function labOf(mount: () => Promise<void>) {
	const screen = { mount, setVisible() {}, setFocused() {} };
	return { engine: { screens: { get: () => screen } } } as unknown as NotebookLab;
}

test("a terminal that fails to mount closes its window, says why, and opens on the next try", async () => {
	const said: string[] = [];
	const tools = windows(layer, (text) => said.push(text));
	let attempts = 0;
	const lab = labOf(() =>
		++attempts === 1 ? Promise.reject(new Error("The terminal did not load.")) : Promise.resolve(),
	);
	tools.show(lab, session, session);
	await expect.poll(() => said).toEqual(["client:console did not open. The terminal did not load."]);
	expect(layer.querySelector(".window")).toBeNull();
	tools.show(lab, session, session);
	await expect.poll(() => layer.querySelector<HTMLElement>(".window")?.style.visibility).toBe("");
	expect(attempts).toBe(2);
});
