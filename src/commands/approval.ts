import type { LabState } from "../model/index.ts";
import type { ParsedLine } from "./define.ts";
import { type ConfirmText, isLineError, type RunContext } from "./types.ts";

/**
 * A person said yes to one line, for what they read of it. The private field makes the type nominal and
 * the class is never exported as a value, so `grantApproval` is the only way
 * to make one. index.ts does not re-export it: only the confirmation surfaces import this file.
 */
class ApprovalToken {
	readonly #line: string;
	readonly #asked: ConfirmText;
	constructor(line: string, asked: ConfirmText) {
		this.#line = line;
		this.#asked = asked;
	}
	/** The approved line in bar grammar; a dangerous run checks it against its own. */
	get line(): string {
		return this.#line;
	}
	/** What they were asked; a dangerous run checks that it would still ask it. */
	get asked(): ConfirmText {
		return this.#asked;
	}
}

export type Approval = ApprovalToken;

export function grantApproval(line: string, asked: ConfirmText): Approval {
	return new ApprovalToken(line, asked);
}

/** Runs a dangerous line only once `ask` says yes to its question, and a safe one as it is. */
export async function runConfirmed(
	parsed: ParsedLine,
	state: LabState,
	context: RunContext,
	ask: (question: string) => boolean,
) {
	if (!parsed.danger) return parsed.run(context);
	const asked = parsed.confirm(state);
	if (isLineError(asked)) throw new Error(asked.message);
	if (!ask(`${asked.question}\n\n${asked.detail}`)) throw new Error("Cancelled.");
	return parsed.run({ ...context, approval: grantApproval(parsed.line, asked) });
}
