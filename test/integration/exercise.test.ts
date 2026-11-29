import { expect, it } from "vitest";
import { createExerciseExecution } from "../../src/ui/exercise/execution.ts";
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
			command: { ...check.command, code: 'sleep 120 & child=$!; echo "$$ $child" > /tmp/check.pids; wait "$child"' },
		});
		expect(timeout).toEqual({ passed: false, detail: "Timed out after 10 seconds." });
		await expect
			.poll(() =>
				machine.run(`read parent child < /tmp/check.pids || exit 1
case "$parent:$child" in *[!0-9:]*|:*|*:) exit 1;; esac
for pid in "$parent" "$child"; do
  if [ -f "/proc/$pid/stat" ] && [ "$(cut -d' ' -f3 "/proc/$pid/stat")" != Z ]; then echo running; exit; fi
done
echo stopped`),
			)
			.toBe("stopped\n");
		machine.type("uninterrupted\r");
		await expect.poll(() => machine.console()).toContain("received-uninterrupted");
	} finally {
		await lab.stop();
	}
});
