import { defineVerb } from "../define.ts";
import { Miss, type Value } from "../grammar/slots.ts";
import { lineError } from "../types.ts";

const url: Value<string> = {
	kind: "positional",
	label: "url",
	noun: "a Markdown URL",
	about: "The HTTP or HTTPS URL of the exercise Markdown.",
	read(text) {
		const address = URL.parse(text);
		return address && ["https:", "http:"].includes(address.protocol) && !address.username && !address.password
			? address.href
			: new Miss(`exercise wants an HTTP or HTTPS URL without credentials, so replace ${text}.`);
	},
	format: (value) => value,
	suggest: () => [],
	schema: { type: "string" },
};

export const exercise = defineVerb({
	name: "exercise",
	about: "open a Markdown exercise",
	description:
		"Fetch a Markdown exercise in the browser, open its window and return its steps, commands and checks. Opening it runs no commands.",
	danger: false,
	inNotebooks: false,
	grammar: { url },
	example: { url: "https://github.com/gregbell/unlab/blob/main/docs/exercises/connect-two-switches.md" },
	plan: ({ url }) => ({ url }),
	describe: ({ url }) => `open ${url}`,
	async execute({ url }, { signal }, deps) {
		try {
			if (!deps.openExercise) throw new Error("This lab has no exercise reader.");
			const data = await deps.openExercise(url, signal);
			return { kind: "visible", text: `opened ${data.title}`, data };
		} catch (error) {
			return {
				kind: "failed",
				error: lineError(error instanceof Error ? error.message : String(error)),
			};
		}
	},
	tool: {
		name: "exercise_open",
		title: "Open a Markdown exercise",
		policy: "ask",
		annotations: { untrustedContentHint: true },
	},
});
