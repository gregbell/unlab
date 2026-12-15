import type { LabState, MachineName } from "../../model/index.ts";
import { defineVerb } from "../define.ts";
import * as slots from "../grammar/slots.ts";

/** Who gets the keyboard back: the pane holding it, or the one the open bar returns to. */
function holder(lab: LabState): MachineName | null {
	const { keyboard } = lab;
	if (keyboard.kind === "pane") return keyboard.machine;
	return keyboard.kind === "bar" ? keyboard.returnTo : null;
}

type Mode = "plain" | "main" | "max";

export const focus = defineVerb({
	name: "focus",
	about: "move the keyboard to a console",
	description: "Move the keyboard to a machine's console or another of its sessions.",
	danger: false,
	inNotebooks: true,
	phases: ["booting", "ready", "stopping", "off", "restoring", "failed"],
	grammar: {
		target: slots.target(),
		mode: slots.exclusive<Mode>("--main brings its window to the front. --max maximizes it, or restores it.", "plain", [
			slots.flag("--main", "main"),
			slots.flag("--max", "max"),
		]),
	},
	example: { target: "node2", mode: "max" },
	plan({ target: { target, machine, session }, mode }) {
		return { target, machine: machine.name, session: session ?? machine.activeSession, mode };
	},
	describe(plan) {
		switch (plan.mode) {
			case "plain":
				return `move the keyboard to ${plan.target}`;
			case "main":
				return `move ${plan.machine} to the front and the keyboard to ${plan.target}`;
			case "max":
				return `maximise ${plan.machine}, or restore it if it is maximised, and move the keyboard to ${plan.target}`;
		}
	},
	window: (plan) => ({ kind: "terminal", session: plan.session, max: plan.mode === "max" }),
	async execute(plan, ctx, deps) {
		deps.dispatch({ type: "cmd/focus", target: plan.target, mode: plan.mode });
		const { machine, session } = plan;
		await deps.until((s) => holder(s) === machine && s.machines[machine]?.activeSession === session, ctx.signal);
		return { kind: "visible", text: `focused ${plan.target}`, data: null };
	},
});
