import type { ExecOutcome } from "../commands/index.ts";
import type { SessionId } from "../model/index.ts";
export interface Submission {
	session: SessionId;
	language: "bash" | "sh";
	body: string;
	signal: AbortSignal;
	stream?: (text: string) => void;
}
export interface BlockResult extends ExecOutcome {
	generation: string;
	interpreter: string;
}

const LIMIT = 256 * 1024;
const encoder = new TextEncoder();

/** Keep the prompt tracker on the full byte stream even after display truncation. */
export function blockOutput(id: string, token: string, stream?: Submission["stream"]) {
	const decoder = new TextDecoder();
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
	function rendered() {
		return (
			output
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
		const index = pending.indexOf("\x1b]133;D;");
		if (index >= 0) {
			const bell = pending.indexOf("\x07", index);
			if (bell !== -1 && pending.slice(index, bell).endsWith(`;unlab=${token}`)) {
				append(pending.slice(0, index));
				pending = "";
				return;
			}
		}
		const count = final ? pending.length : Math.max(0, pending.length - 64);
		append(pending.slice(0, count));
		pending = pending.slice(count);
	}
	return {
		write(bytes: Uint8Array) {
			pending += decoder.decode(bytes, { stream: true });
			drain(false);
			if (stream && pid && !truncated) stream(rendered() + pending.split("\x1b")[0]);
		},
		finish() {
			pending += decoder.decode();
			drain(true);
			if (!pid || !interpreter) throw new Error("Unknown shell response. Check the terminal.");
			return { pid, interpreter, output: rendered().replace(/\n$/, ""), truncated };
		},
	};
}
