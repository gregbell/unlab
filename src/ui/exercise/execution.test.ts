import { expect, it } from "vitest";
import { storeLab } from "../../../test/support/store-lab.ts";
import { createExerciseExecution } from "./execution.ts";

it.each([
	["mkswitch left\nspawn 1 alpine --name router\nspawn 1 alpine --name router", /Line 3 .*router/],
	["mkswitch left\nspawn 8 alpine --net left\nspawn 1 alpine --net left", /Line 3 .*port/],
	["spawn 9 alpine --no-net\nspawn 8 alpine --no-net", /Line 2 .*16/],
	[Array.from({ length: 8 }, (_, i) => `mkswitch rack-${i}`).join("\n"), /Line 8 .*switch/],
] as const)("refuses a conflicting setup without changing the lab", async (code, expected) => {
	const lab = storeLab();
	const runner = createExerciseExecution(lab.deps, lab.registry, async () => {
		throw new Error("unexpected shell");
	});
	const initial = lab.store.state;
	await expect(runner.runBlock("setup", code)).rejects.toThrow(expected);
	expect(lab.store.state).toBe(initial);
	expect(lab.effects).toEqual([]);
});

it("matches the cut cable in topology's report", async () => {
	const lab = storeLab();
	await lab.lab(1);
	await lab.run("link down node1");
	const runner = createExerciseExecution(lab.deps, lab.registry, async () => {
		throw new Error("unexpected shell");
	});
	const check = {
		id: "cable",
		text: "port is cut",
		command: { kind: "lab", code: "topology" } as const,
		expect: "… node1 … cut",
	};
	expect(await runner.runCheck(check)).toEqual({ passed: true });
	expect(await runner.runCheck({ ...check, expect: "missing" })).toEqual({
		passed: false,
		detail: "Missing line: missing",
	});
});

it("refuses to replace a switch present when setup was requested", async () => {
	const lab = storeLab();
	await lab.run("mkswitch left");
	const runner = createExerciseExecution(lab.deps, lab.registry, async () => {
		throw new Error("unexpected shell");
	});
	const initial = lab.store.state;
	await expect(runner.runBlock("setup", "rmswitch left\nmkswitch left")).rejects.toThrow("The lab already has left.");
	expect(lab.store.state).toBe(initial);
});
