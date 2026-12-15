import type { Cell } from "./source.ts";

export interface ReviewRequest {
	readonly scope:
		| "Run cell"
		| "Run all in the working lab"
		| "Discard the working lab and run all"
		| "Verify in a clean lab · 180 seconds per cell";
	/** Where the document came from. Empty for one that was written here. */
	readonly origin: string;
	/** The blocks in question: the review lists what of them will run and what will not. */
	readonly cells: readonly Cell[];
}

/** Asks the reader whether the commands may run. */
export type Reviewer = (request: ReviewRequest) => Promise<boolean>;

/** What the reader approves: where the commands come from, what they can reach, and every one of them in full. */
export function reviewText({ scope, origin, cells }: ReviewRequest): string {
	const runs = cells.filter((cell) => cell.kind === "run");
	const ignored = cells.filter((cell) => cell.kind === "example").map((cell) => cell.info || "example");
	return [
		scope,
		origin || "Local document",
		"Machines can contact each other and use the package gateway. Reload discards guest files and shell state. CLI, SSH sharing and general forwarding are disabled.",
		`${runs.length} runnable · Ignored: ${ignored.join(", ") || "none"}`,
		runs.map((cell) => `${cell.info}\n${cell.code}`).join("\n\n"),
	].join("\n\n");
}
