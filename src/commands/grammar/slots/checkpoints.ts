import { type CheckpointName, MAX_NAME, machineList, parseCheckpointName, sizeText } from "../../../model/index.ts";
import type { Suggestion } from "../../types.ts";
import { Miss, type ReadContext, type Value } from "../core.ts";

const CHECKPOINT = "A checkpoint's name: lowercase letters, digits and hyphens, such as before-upgrade.";

function readCheckpoint(text: string, { verb }: ReadContext): CheckpointName | Miss {
	const name = parseCheckpointName(text);
	if (name) return name;
	const lower = parseCheckpointName(text.toLowerCase());
	const why = lower
		? `A checkpoint's name is in lowercase letters, so use ${lower}.`
		: text.length > MAX_NAME
			? `A checkpoint's name has at most ${MAX_NAME} characters, and that is ${text.length}.`
			: `${verb} wants a name of lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen, such as before-upgrade, not ${text}.`;
	return new Miss(why, undefined, false);
}

/** A name for a checkpoint that is not there yet. Whether the machine has one of that name is the verb's to say. */
export function newCheckpoint(): Value<CheckpointName> {
	return {
		kind: "positional",
		label: "checkpoint",
		noun: "a name for the checkpoint such as before-upgrade",
		about: CHECKPOINT,
		read: readCheckpoint,
		suggest: () => [],
		format: (name) => name,
		schema: { type: "string" },
	};
}

/** The name of a checkpoint that is there. Whether it is the machine's is the verb's to say. */
export function checkpoint(): Value<CheckpointName> {
	return {
		kind: "positional",
		label: "checkpoint",
		noun: "a checkpoint such as before-upgrade",
		about: CHECKPOINT,
		read: readCheckpoint,
		suggest: (_typed, { lab }) =>
			machineList(lab).flatMap((m) =>
				m.sets.checkpoints.map(
					({ name, bytes }): Suggestion => ({
						insert: name,
						label: name,
						detail: `${m.name} · ${sizeText(bytes)}`,
						hue: m.hue,
					}),
				),
			),
		format: (name) => name,
		schema: { type: "string" },
	};
}
