import type { CaptureView } from "../../capture/index.ts";
import type { CommandService } from "../../commands/index.ts";
import type { ReadStore, SessionId } from "../../model/index.ts";
import type { ShellOutcome } from "./outcome.ts";

declare const labBrand: unique symbol;
export type LabId = string & { readonly [labBrand]: true };

/** What the Notebook page asks of the composition root. Nothing else of the runtime reaches it. */
export interface NotebookServices {
	readonly labs: LabFactory;
}

export interface LabFactory {
	/** A new lab with temporary disks of its own. Without `events` nobody hears what it announces or takes its downloads. */
	open(events?: LabEvents): Promise<NotebookLab>;
	/** What every lab is built from, for the head of a Verify report. */
	environment(): Promise<Environment>;
}

export interface LabEvents {
	announce(message: string): void;
	download(name: string, mime: string, bytes: Uint8Array): void;
}

export interface Environment {
	readonly kernel: string;
	readonly unkernel: string;
	readonly images: readonly string[];
}

/** The screen of one session. It mounts once. */
export interface NotebookTerminal {
	mount(element: HTMLElement): Promise<void>;
	setVisible(visible: boolean): void;
	setFocused(focused: boolean): void;
}

export interface ShellRequest {
	readonly session: SessionId;
	readonly language: "bash" | "sh";
	readonly body: string;
	readonly signal: AbortSignal;
	/** Called once, as the cell's line is typed into the shell. */
	readonly submitted: () => void;
	readonly stream: (text: string) => void;
}

export interface NotebookLab {
	readonly id: LabId;
	/** Aborts when the lab is disposed. */
	readonly lifetime: AbortSignal;
	readonly store: ReadStore;
	readonly commands: CommandService;
	readonly capture: CaptureView;
	/** Milliseconds since the lab opened, on the clock that stamps its packets. */
	now(): number;
	terminal(session: SessionId): NotebookTerminal | undefined;
	/** Runs one shell cell. It answers with what happened and never rejects for a reason of the lab's. */
	shell(request: ShellRequest): Promise<ShellOutcome>;
	/** Names the shell a session's last cell ran in. It changes when that shell is replaced. */
	shellGeneration(session: SessionId): string | undefined;
	/** Keeps typing out of every terminal while a replay runs. */
	reserveInput(): { readonly release: () => void } | { readonly refused: string };
	/** Stops the machines and deletes their disks. Safe to call again. */
	dispose(): Promise<void>;
}
