import { describe, expect, it } from "vitest";
import { storeLab } from "../../../test/support/store-lab.ts";

describe("focus", () => {
	it("moves the keyboard to a machine or a session, and can promote or maximise its pane", async () => {
		const lab = storeLab();
		await lab.lab(3);
		await lab.run("sh node2");
		const will = (line: string) => {
			const preview = lab.parsed(line).preview(lab.store.state);
			return "will" in preview ? preview.will : preview.message;
		};
		expect(will("focus node1")).toBe("move the keyboard to node1");
		expect(will("focus node3 --main")).toBe("move node3 to the front and the keyboard to node3");
		expect(will("focus node2:console --max")).toBe(
			"maximise node2, or restore it if it is maximised, and move the keyboard to node2:console",
		);
		expect(await lab.run("focus node2:console --main")).toMatchObject({ kind: "visible" });
		expect(lab.store.state.keyboard).toEqual({ kind: "pane", machine: "node2" });
		expect(lab.store.state.machines.node2?.activeSession).toBe("node2:console");
		expect(lab.store.state.panes.order[0]).toBe("node2");
	});

	it("takes booting and failed machines, whose panes are worth looking at", async () => {
		const lab = storeLab();
		await lab.run("spawn 1 alpine");
		expect(await lab.run("focus node1")).toMatchObject({ kind: "visible" });
		expect(lab.parse("focus node1 --main --max")).toMatchObject({
			message: "focus takes --main or --max, not both. Nothing was changed.",
		});
		expect(lab.registry.find("focus")?.tool).toBeNull();
	});

	it("logs the window that the desktop brings to the front: the terminal, maximized for --max, or the inspector for capture", async () => {
		const lab = storeLab();
		await lab.lab(2);
		const asked = async (line: string) => {
			await lab.run(line);
			return lab.store.state.log.at(-1)?.window;
		};
		expect(await asked("focus node2")).toEqual({ kind: "terminal", session: "node2:console", max: false });
		expect(await asked("focus node1 --main")).toEqual({ kind: "terminal", session: "node1:console", max: false });
		expect(await asked("focus node1 --max")).toEqual({ kind: "terminal", session: "node1:console", max: true });
		expect(await asked("sh node1")).toEqual({ kind: "terminal", session: "node1:sh1", max: false });
		expect(await asked("capture node1")).toEqual({ kind: "inspector" });
		expect(await asked("ls")).toBeNull();
	});
});
