import type { ExecOutcome } from "../commands/index.ts";
import type { SessionId } from "../model/index.ts";
export interface Submission {
	session: SessionId;
	language: "bash" | "sh";
	body: string;
	signal: AbortSignal;
	stream?: (text: string) => void;
	/** Called once, as the cell's line is typed into the shell. A cell that fails before this ran nothing. */
	onSubmitted?: () => void;
}
export interface BlockResult extends ExecOutcome {
	exitCode: number;
	generation: string;
	interpreter: string;
}
/** The shell took a cell and ran none of its body. */
export class NotRun extends Error {
	override readonly name = "NotRun";
}

const LIMIT = 256 * 1024;
const encoder = new TextEncoder();

/** Keep the prompt tracker on the full byte stream even after display truncation. */
export function blockOutput(id: string, token: string, stream?: Submission["stream"]) {
	const decoder = new TextDecoder();
	let done = false;
	const start = `\x1e${id}:`;
	let pending = "",
		pid = "",
		interpreter = "",
		output = "",
		size = 0,
		truncated = false;
	function append(text: string) {
		if (truncated) return;
		const bytes = encoder.encode(text);
		if (bytes.length > LIMIT - size) {
			text = new TextDecoder().decode(bytes.subarray(0, LIMIT - size), { stream: true });
			truncated = true;
		}
		output += text;
		size += bytes.length;
	}
	function rendered(value = output) {
		return (
			value
				// biome-ignore lint/suspicious/noControlCharactersInRegex: Strip terminal escape sequences.
				.replace(/\x1b(?:\][^\x07]*(?:\x07|$)|\[[0-?]*[ -/]*[@-~])/g, "")
				.replaceAll("\r\n", "\n")
				.split("\n")
				.map((line) => line.slice(line.lastIndexOf("\r") + 1))
				.join("\n")
				// biome-ignore lint/suspicious/noControlCharactersInRegex: Discard non-printing terminal bytes.
				.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
		);
	}
	function drain(final: boolean) {
		if (!pid) {
			const at = pending.indexOf(start);
			if (at < 0) {
				pending = pending.slice(-start.length);
				return;
			}
			const end = pending.indexOf("\x1f", at);
			if (end < 0) {
				pending = pending.slice(at, at + 256);
				return;
			}
			[pid, interpreter] = pending.slice(at + start.length, end).split(":");
			pending = pending.slice(end + 1);
		}
		const suffix = `;unlab=${token}\x07`;
		const prefix = "\x1b]133;D;";
		let index = pending.indexOf(prefix);
		while (index !== -1) {
			const status = pending.slice(index + prefix.length, index + prefix.length + 3).match(/^\d{1,3}/)?.[0];
			if (status && pending.startsWith(suffix, index + prefix.length + status.length)) {
				append(pending.slice(0, index));
				pending = "";
				done = true;
				return;
			}
			index = pending.indexOf(prefix, index + 1);
		}
		const count = final ? pending.length : Math.max(0, pending.length - 64);
		const boundary = count > 0 && /[\uD800-\uDBFF]/.test(pending[count - 1]) ? count - 1 : count;
		append(pending.slice(0, boundary));
		pending = pending.slice(boundary);
	}
	return {
		write(bytes: Uint8Array) {
			if (done) return;
			pending += decoder.decode(bytes, { stream: true });
			drain(false);
			if (stream && pid && !truncated) stream(rendered(output + pending.split("\x1b")[0]));
		},
		finish() {
			pending += decoder.decode();
			drain(true);
			if (!pid || !interpreter) throw new Error("Unknown shell response. Check the terminal.");
			return { pid, interpreter, output: rendered().replace(/\n$/, ""), truncated };
		},
	};
}
