import type { LabState, Phase } from "../../model/index.ts";
import type { JsonSchema, Suggestion } from "../types.ts";

export interface ReadContext {
	readonly verb: string;
	readonly lab: LabState;
	/** The lifecycle phases this verb acts on. Machines in other phases are skipped or refused. */
	readonly phases: readonly Phase[];
	/** The line runs with no one at the lab's windows, so a bare machine is its console. */
	readonly unattended?: boolean;
}

/**
 * A token that does not fit. Without a message the engine says
 * `<verb> wants <noun> here, not <token>.` `part` narrows the fix to a span
 * of the token, such as one name in `node1,nodx`. A token that names
 * something real in the wrong state is not a typo, so it is not `fixable`.
 */
export class Miss {
	constructor(
		readonly message?: string,
		readonly part?: { readonly start: number; readonly end: number },
		readonly fixable = true,
	) {}
}

/** One token's worth of typed value. Used directly as a positional slot, or after an option flag. */
export interface Value<T> {
	readonly kind: "positional";
	/** In the signature: `count`, `up | down`, `machines`. */
	readonly label: string;
	/** In sentences: `a count such as 2`, `up or down`. */
	readonly noun: string;
	/** What help and the tool's schema say it is. */
	readonly about: string;
	read(text: string, ctx: ReadContext): T | Miss;
	/** Full-token inserts for what is typed so far; the engine filters them by prefix. */
	suggest(typed: string, ctx: ReadContext): readonly Suggestion[];
	format(value: T): string;
	/** How a tool's text is written as one word. Left out, it has to be one. */
	quote?(text: string): string;
	readonly schema: Omit<JsonSchema, "description">;
}

/**
 * A value that names something in the lab, which can change after the line
 * is read. The line keeps what was read, and each plan of it gets what
 * `resolve` finds in the lab that it plans against.
 */
export interface Live<T, R> extends Value<T> {
	resolve(value: T, ctx: ReadContext): R | Miss;
}

export function isLive(slot: Slot): slot is Live<unknown, unknown> {
	return slot.kind === "positional" && "resolve" in slot;
}

/** A value that can be left out, with nothing after it. Null is what left out says. */
export interface Optional<T> {
	readonly kind: "optional";
	readonly about: string;
	readonly value: Value<T>;
}

export type Flag = `--${string}`;

export type Variant<T> =
	| { readonly flag: Flag; readonly value: Value<T> }
	| { readonly flag: Flag; readonly constant: T };

/** Mutually exclusive flags filling one argument, with the value used when all are left out. */
export interface Options<T> {
	readonly kind: "options";
	readonly about: string;
	readonly variants: readonly Variant<T>[];
	readonly default: T;
}

/** Why words cannot be read: the one at fault by its place in them, and what it could have been instead. */
export interface WordsFault {
	readonly message: string;
	readonly start: number;
	readonly instead: readonly string[];
}

/** The remaining plain tokens, joined by single spaces. */
export interface Rest {
	readonly kind: "rest";
	readonly label: string;
	readonly about: string;
	/** Left out, any words are read. */
	check?(text: string, ctx: ReadContext): WordsFault | null;
	/** For the word under the caret, as a value's. Left out, none. */
	suggest?(typed: string, ctx: ReadContext): readonly Suggestion[];
}

/** Everything after a bare `--`. */
export interface Passthrough {
	readonly kind: "passthrough";
	readonly label: string;
	readonly about: string;
}

/** Everything after a bare `--` and one space, whatever it is, and it can be nothing. */
export interface Verbatim {
	readonly kind: "verbatim";
	readonly label: string;
	readonly about: string;
}

export type Slot = Value<unknown> | Optional<unknown> | Options<unknown> | Rest | Passthrough | Verbatim;
export type Grammar = Readonly<Record<string, Slot>>;

type SlotValue<S> =
	S extends Value<infer T> ? T : S extends Optional<infer T> ? T | null : S extends Options<infer T> ? T : string;
export type ArgsOf<G extends Grammar> = { readonly [K in keyof G]: SlotValue<G[K]> };
/** The arguments as a plan takes them: each live value as the lab it plans against has it. */
export type PlanArgsOf<G extends Grammar> = {
	readonly [K in keyof G]: G[K] extends Live<infer _T, infer R> ? R : SlotValue<G[K]>;
};

export function list(words: readonly string[], conjunction: string): string {
	if (words.length < 2) return words.join("");
	return `${words.slice(0, -1).join(", ")} ${conjunction} ${words[words.length - 1]}`;
}

/** Each part of a comma list read in turn. A part that does not fit is the miss, pointed at in the token. */
export function readList<T>(text: string, readPart: (part: string) => T | Miss): readonly T[] | Miss {
	const read: T[] = [];
	let start = 0;
	for (const part of text.split(",")) {
		const value = readPart(part);
		if (value instanceof Miss) {
			const at = value.part ?? { start: 0, end: part.length };
			return new Miss(value.message, { start: start + at.start, end: start + at.end }, value.fixable);
		}
		read.push(value);
		start += part.length + 1;
	}
	return read;
}

/**
 * For the part of a comma list under the caret, each written after the parts
 * before it, which `forPart` is given. `all` is offered for the first part only.
 */
export function suggestPart(
	typed: string,
	forPart: (listed: readonly string[]) => readonly Suggestion[],
	all?: Suggestion,
): readonly Suggestion[] {
	const head = typed.slice(0, typed.lastIndexOf(",") + 1);
	const next = forPart(head.split(",")).map((s) => ({ ...s, insert: head + s.insert }));
	return head === "" && all ? [...next, all] : next;
}

export const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

export function count(
	about: string,
	opts: { label?: string; noun?: string; suggest?: (lab: LabState) => readonly number[] } = {},
): Value<number> {
	return {
		kind: "positional",
		label: opts.label ?? "count",
		noun: opts.noun ?? "a count such as 2",
		about,
		read(text) {
			const n = Number(text);
			return POSITIVE_INTEGER.test(text) && Number.isSafeInteger(n) ? n : new Miss();
		},
		suggest(_typed, ctx) {
			return (opts.suggest?.(ctx.lab) ?? []).map((n) => ({ insert: String(n), label: String(n) }));
		},
		format: String,
		schema: { type: "integer", minimum: 1 },
	};
}

export function choice<const C extends string>(about: string, choices: readonly C[]): Value<C> {
	return {
		kind: "positional",
		label: choices.join(" | "),
		noun: list(choices, "or"),
		about,
		read(text) {
			return choices.find((c) => c === text) ?? new Miss();
		},
		suggest() {
			return choices.map((c) => ({ insert: c, label: c }));
		},
		format: (c) => c,
		schema: { type: "string", enum: choices },
	};
}

export function optional<T>(value: Value<T>): Optional<T> {
	return { kind: "optional", about: value.about, value };
}

export function option<T>(flag: Flag, value: Value<T>, defaultValue: T): Options<T> {
	return { kind: "options", about: value.about, variants: [{ flag, value }], default: defaultValue };
}

export function valued<T>(flag: Flag, value: Value<T>): Variant<T> {
	return { flag, value };
}

export function flag<const T>(flag: Flag, constant: T): Variant<T> {
	return { flag, constant };
}

/** `--net switch0 | --no-net`. At most one variant takes a value, so a value always formats one way. */
export function exclusive<T>(about: string, defaultValue: T, variants: readonly Variant<T>[]): Options<T> {
	if (variants.filter((v) => "value" in v).length > 1) {
		throw new Error(`exclusive(${variants.map((v) => v.flag).join(", ")}): at most one variant may take a value`);
	}
	return { kind: "options", about, variants, default: defaultValue };
}

export function text(label: string, about: string): Rest {
	return { kind: "rest", label, about };
}

export function passthrough(label: string, about: string): Passthrough {
	return { kind: "passthrough", label, about };
}

export function verbatim(label: string, about: string): Verbatim {
	return { kind: "verbatim", label, about };
}

/** The slot takes what follows `--`. */
export function endsLine(slot: Slot): slot is Passthrough | Verbatim {
	return slot.kind === "passthrough" || slot.kind === "verbatim";
}
