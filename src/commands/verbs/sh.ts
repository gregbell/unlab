import { parseSessionId, type SessionId } from "../../model/index.ts";
import { defineVerb } from "../define.ts";
import * as slots from "../grammar/slots.ts";
import type { Result } from "../types.ts";

export const sh = defineVerb({
	name: "sh",
	about: "open another shell on a machine",
	description:
		"Open another shell on a machine and move the keyboard to it. It is a session, such as node2:sh1, that exec can name.",
	danger: false,
	inNotebooks: true,
	grammar: { machine: slots.machine() },
	example: { machine: "node2" },
	plan({ machine: m }) {
		const session: SessionId = `${m.name}:sh${m.nextShell}`;
		return { machine: m.name, session };
	},
	describe: (plan) => `open ${plan.session}, another shell on ${plan.machine}, and move the keyboard to it`,
	window: (plan) => ({ kind: "terminal", session: plan.session, max: false }),
	async execute(plan, ctx, deps) {
		deps.dispatch({ type: "cmd/shell", machine: plan.machine });
		if (!ctx.unattended) deps.dispatch({ type: "cmd/focus", target: plan.session, mode: "plain" });
		await deps.until(
			(s) => (ctx.unattended ? s.sessions[plan.session]?.shell === "prompt" : s.sessions[plan.session] !== undefined),
			ctx.signal,
		);
		return { kind: "visible", text: `opened ${plan.session}`, data: { session: plan.session } };
	},
});

/** The session that a run of sh opened, or null when it opened none. */
export function shellOpened(result: Result | null): SessionId | null {
	if (result?.kind !== "visible") return null;
	const { data } = result;
	const session = typeof data === "object" && data !== null && "session" in data ? data.session : null;
	return typeof session === "string" ? (parseSessionId(session)?.session ?? null) : null;
}
