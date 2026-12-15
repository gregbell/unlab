import { type Cell, parseNotebook, type Range, splice } from "./source.ts";

declare const cellBrand: unique symbol;
/** Names one cell for as long as it is in the document, through typing, moves and Undo. It is never a position. */
export type CellId = string & { readonly [cellBrand]: true };

export interface KeyedCell extends Cell {
	readonly id: CellId;
}

/** Every change to the source of a document is one of these. */
export type SourceEdit =
	| {
			readonly kind: "splice";
			readonly range: Readonly<Range>;
			readonly text: string;
			/** The edit can add, remove or retarget a block, so the page has to draw the blocks again. */
			readonly structural: boolean;
			/** More typing in the area that the edit before it typed in. Undo takes both back as one step. */
			readonly continues: boolean;
	  }
	/** Swaps a cell with the block above or below it. */
	| { readonly kind: "move"; readonly id: CellId; readonly by: -1 | 1 }
	| { readonly kind: "duplicate"; readonly id: CellId }
	| { readonly kind: "delete"; readonly id: CellId };

export interface NotebookDocument {
	readonly source: string;
	/** The line break that the source was opened with. */
	readonly eol: string;
	/** Goes up with every change, Undo and the opening of another source included. */
	readonly revision: number;
	cells(): readonly KeyedCell[];
	cell(id: CellId): KeyedCell | undefined;
	/** The whole fence of a cell as it is now. */
	text(id: CellId): string | undefined;
	/** False when the edit leaves the document as it was. */
	apply(edit: SourceEdit): boolean;
	/** Takes back the last step and gives every cell the id it had then. False when there is no step to take back. */
	undo(): boolean;
	/**
	 * Opens another source in place of this one. Its cells are new and there is nothing to undo. Listeners are not
	 * told: they hear of edits, and whoever opens a source draws it.
	 */
	load(source: string): void;
	subscribe(listener: (change: { readonly structural: boolean }) => void): () => void;
}

/** The text of a cell, by the id it has. */
interface Tracked extends Readonly<Range> {
	readonly id: CellId;
}

/** Who is who in a source. */
interface Identities {
	readonly cells: readonly KeyedCell[];
	/**
	 * Cells whose text is whole and is no cell just now, as when a fence being typed above one has not been closed.
	 * Each is itself again once a cell is exactly its text.
	 */
	readonly dormant: readonly Tracked[];
}

/**
 * Where an edit left a stretch of text: at a place, with no `end` when the edit changed text inside it, or nowhere
 * when the edit took the start of it.
 */
type Carry = (text: Readonly<Range>) => { readonly start: number; readonly end?: number } | undefined;

/** The text in `span` gave way to text that is longer by `delta`. */
function replaced(span: Readonly<Range>, delta: number): Carry {
	return ({ start, end }) => {
		if (end <= span.start) return { start, end };
		if (start >= span.end) return { start: start + delta, end: end + delta };
		return start < span.start ? { start } : undefined;
	};
}

/** Two stretches of text changed places around what is between them. */
function swapped(first: Readonly<Range>, last: Readonly<Range>): Carry {
	const down = last.end - first.end;
	const up = last.start - first.start;
	return ({ start, end }) => {
		if (end <= first.start || start >= last.end) return { start, end };
		if (start >= first.start && end <= first.end) return { start: start + down, end: end + down };
		if (start >= last.start && end <= last.end) return { start: start - up, end: end - up };
		if (start >= first.end && end <= last.start) return { start: start + down - up, end: end + down - up };
		return undefined;
	};
}

const keyed = (cell: Cell, id: CellId): KeyedCell => Object.freeze({ ...cell, id });

// One counter for the page, so a run that outlives its document never meets its id in the next one.
let minted = 0;
const mint = () => `cell-${++minted}` as CellId;

/**
 * The cells of an edited source, each with the id of the cell it was. An id goes with its text: a cell keeps it when
 * the edit left its text alone, wherever the text is now, or changed the text and left its first line where it was.
 * Every other cell is new. No id is ever given for being in the same place in the list.
 */
function rekey(before: Identities, carry: Carry, after: readonly Cell[]): Identities {
	const whole = new Map<string, Tracked>();
	const edited = new Map<number, CellId>();
	const place = ({ start, end }: Readonly<Range>) => `${start}:${end}`;
	const follow = (id: CellId, text: Readonly<Range>, isCell: boolean) => {
		const now = carry(text);
		if (!now) return;
		const { start, end } = now;
		if (end !== undefined) whole.set(place({ start, end }), { id, start, end });
		else if (isCell) edited.set(start, id);
	};
	for (const cell of before.cells) follow(cell.id, cell, true);
	for (const text of before.dormant) follow(text.id, text, false);
	const cells = after.map((cell) => {
		const same = whole.get(place(cell));
		if (same) whole.delete(place(cell));
		return keyed(cell, same?.id ?? edited.get(cell.start) ?? mint());
	});
	return { cells, dormant: [...whole.values()] };
}

/** The part of a replacement that differs from what it replaces, and how much longer it makes the source. */
function difference(source: string, range: Readonly<Range>, text: string) {
	const length = range.end - range.start;
	const most = Math.min(length, text.length);
	let head = 0;
	while (head < most && source.charCodeAt(range.start + head) === text.charCodeAt(head)) head++;
	let tail = 0;
	while (tail < most - head && source.charCodeAt(range.end - 1 - tail) === text.charCodeAt(text.length - 1 - tail))
		tail++;
	return replaced({ start: range.start + head, end: range.end - tail }, text.length - length);
}

/** The one owner of a notebook's source, of the identity of its cells, and of what Undo restores. */
export function createDocument(initial: string): NotebookDocument {
	const opened = (text: string): Identities => ({
		cells: parseNotebook(text).map((cell) => keyed(cell, mint())),
		dormant: [],
	});
	const lineBreak = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
	let source = initial;
	let identities = opened(source);
	let revision = 0;
	let eol = lineBreak(source);
	const history: { readonly source: string; readonly ids: readonly CellId[]; readonly dormant: readonly Tracked[] }[] =
		[];
	const listeners = new Set<(change: { readonly structural: boolean }) => void>();
	function commit(next: string, who: Identities, structural: boolean) {
		source = next;
		identities = who;
		revision++;
		for (const listener of [...listeners]) listener({ structural });
	}
	const cell = (id: CellId) => identities.cells.find((c) => c.id === id);
	/** The source after a move, a duplicate or a delete, and where it left the text. Nothing when there is no such cell, or no block to move past. */
	function arranged(edit: Exclude<SourceEdit, { kind: "splice" }>): { next: string; carry: Carry } | undefined {
		const { cells } = identities;
		const index = cells.findIndex((c) => c.id === edit.id);
		const from = cells[index];
		if (!from) return;
		const raw = source.slice(from.start, from.end);
		if (edit.kind === "delete") return { next: splice(source, from, ""), carry: replaced(from, -raw.length) };
		if (edit.kind === "duplicate") {
			const copy = eol + eol + raw;
			return {
				next: splice(source, from, raw + copy),
				carry: replaced({ start: from.end, end: from.end }, copy.length),
			};
		}
		const other = cells[index + edit.by];
		if (!other) return;
		const [first, last] = edit.by < 0 ? [other, from] : [from, other];
		return {
			next:
				source.slice(0, first.start) +
				source.slice(last.start, last.end) +
				source.slice(first.end, last.start) +
				source.slice(first.start, first.end) +
				source.slice(last.end),
			carry: swapped(first, last),
		};
	}
	return {
		get source() {
			return source;
		},
		get eol() {
			return eol;
		},
		get revision() {
			return revision;
		},
		cells: () => identities.cells,
		cell,
		text(id) {
			const found = cell(id);
			return found && source.slice(found.start, found.end);
		},
		apply(edit) {
			const typed = edit.kind === "splice";
			const change = typed
				? { next: splice(source, edit.range, edit.text), carry: difference(source, edit.range, edit.text) }
				: arranged(edit);
			// A cell moved past its twin leaves the same text, and still changes which of the two is which.
			if (!change || (typed && change.next === source)) return false;
			if (!typed || !edit.continues)
				history.push({ source, ids: identities.cells.map((c) => c.id), dormant: identities.dormant });
			commit(change.next, rekey(identities, change.carry, parseNotebook(change.next)), !typed || edit.structural);
			return true;
		},
		undo() {
			const previous = history.pop();
			if (!previous) return false;
			commit(
				previous.source,
				{
					cells: parseNotebook(previous.source).map((c, i) => keyed(c, previous.ids[i])),
					dormant: previous.dormant,
				},
				true,
			);
			return true;
		},
		load(next) {
			source = next;
			identities = opened(next);
			eol = lineBreak(next);
			history.length = 0;
			revision++;
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
