import { expect, it } from "vitest";
import { createExerciseExecution } from "../../src/exercise/execution.ts";
import { storeLab } from "../support/store-lab.ts";
import { bootLab } from "./lab.ts";

it("checks in a fresh shell while the reader's foreground command is waiting", async () => {
	const lab = await bootLab([{ n: 1, ports: [1], distro: "lab" }]);
	try {
		const [machine] = lab.machines;
		machine.type('printf "waiting-%s\\n" for-input; read answer; printf "received-%s\\n" "$answer"\r');
		await expect.poll(() => machine.console()).toContain("waiting-for-input");
		const { deps, registry } = storeLab();
		const runner = createExerciseExecution(deps, registry, (_, code, signal) => machine.exerciseShell(code, signal));
		const check = {
			id: "shell",
			text: "read hostname",
			command: { kind: "sh", machine: "node1", code: "hostname" } as const,
			expect: "node1",
		};
		expect(await runner.runCheck(check)).toEqual({ passed: true });
		expect(await runner.runCheck({ ...check, command: { ...check.command, code: "exit 7" } })).toEqual({
			passed: false,
			detail: "Exit code 7.",
		});
		const timeout = await runner.runCheck({
			...check,
			command: { ...check.command, code: "echo $ > /tmp/check.pid; exec sleep 30" },
		});
		expect(timeout).toEqual({ passed: false, detail: "Timed out after 10 seconds." });
		await expect
			.poll(() => machine.run("test ! -e /proc/$(cat /tmp/check.pid) && echo stopped || echo running"))
			.toBe("stopped\n");
		machine.type("uninterrupted\r");
		await expect.poll(() => machine.console()).toContain("received-uninterrupted");
	} finally {
		await lab.stop();
	}
});
