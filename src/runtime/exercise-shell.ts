import type { KernelInstance } from "unkernel";
import type { ShellResult } from "./protocol.ts";

// The guest server signals the session leader alone. Keep a parent shell to end the whole process group,
// including pipelines and children, when the reader closes a check or its time runs out.
const SUPERVISE = `trap 'kill -KILL -$$' TERM
/bin/sh -c "$1" </dev/null 2>&1 &
wait "$!"`;

export async function exerciseShell(vm: KernelInstance, code: string, signal: AbortSignal): Promise<ShellResult> {
	const job = await vm.spawn("/bin/sh", ["-c", SUPERVISE, "sh", code], { pty: false, signal });
	const cancel = () => job.kill("TERM");
	signal.addEventListener("abort", cancel, { once: true });
	if (signal.aborted) cancel();
	try {
		let size = 0;
		let output = "";
		const decode = new TextDecoder();
		const sink = new WritableStream<Uint8Array>({
			write(bytes) {
				size += bytes.length;
				if (size > 256 * 1024) {
					cancel();
					throw new Error("Check output exceeded 256 KiB.");
				}
				output += decode.decode(bytes, { stream: true });
			},
		});
		await Promise.all([job.stdin.close(), job.stderr.cancel(), job.stdout.pipeTo(sink)]);
		const end = await job.ended;
		signal.throwIfAborted();
		return { exitCode: end.type === "exit" ? end.code : null, output: output + decode.decode() };
	} finally {
		signal.removeEventListener("abort", cancel);
		await job.close();
	}
}
