import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecResult, KernelHandle } from "unkernel";
import { afterEach, describe, expect, test, vi } from "vitest";
import { shareGuestSsh } from "./shared-ssh.ts";
import { SshServer } from "./ssh-server.ts";
import type { FromSharedGuest, ToSharedGuest } from "./tailcat-protocol.ts";

type Guest = Pick<KernelHandle, "exec" | "connect">;

/** An exec that answers as the guest's does when asked for text. */
const execAs = (run: (file: string, args: readonly string[]) => ExecResult<string>) =>
	(async (file: string, args: readonly string[] = []) => run(file, args)) as KernelHandle["exec"];

/** A guest whose shell is this machine's. */
const shellGuest = {
	exec: execAs((file, args) => {
		const ran = spawnSync(file, args, { encoding: "utf8" });
		return { exitCode: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr } as ExecResult<string>;
	}),
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("an SSH server that a share started", () => {
	test("takes its state directory away when it stops, keys and all", async () => {
		const dir = mkdtempSync(join(tmpdir(), "unlab-ssh-"));
		for (const file of ["host_key", "authorized_keys"]) writeFileSync(join(dir, file), "key");
		const server = new SshServer(shellGuest, async () => ({ dir: "/nowhere", programs: [] }), dir);
		await server.stop();
		expect(existsSync(dir)).toBe(false);
	});
});

describe("a guest's SSH shared over a port", () => {
	test("hands on what the guest's server sends, and moves its bytes rather than copying them", async () => {
		vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ guestDir: "/opt/ssh", programs: [] })));
		const chunk = Uint8Array.of(1, 2, 3);
		const guest: Guest = {
			exec: execAs(() => ({ exitCode: 0, stdout: "47022\n", stderr: "" }) as ExecResult<string>),
			connect: async () =>
				({
					readable: new ReadableStream({ start: (c) => c.enqueue(chunk) }),
					writable: new WritableStream(),
					close: async () => {},
				}) as unknown as Awaited<ReturnType<Guest["connect"]>>,
		};
		const { port1, port2 } = new MessageChannel();
		const heard: FromSharedGuest[] = [];
		const waiters: (() => void)[] = [];
		port2.onmessage = ({ data }: MessageEvent<FromSharedGuest>) => {
			heard.push(data);
			for (const wake of waiters.splice(0)) wake();
		};
		const until = async (type: FromSharedGuest["type"]) => {
			for (;;) {
				const found = heard.find((m) => m.type === type);
				if (found) return found;
				await new Promise<void>((wake) => waiters.push(wake));
			}
		};
		const send = (message: ToSharedGuest) => port2.postMessage(message);
		const stop = shareGuestSsh(guest, port1);
		try {
			send({ type: "configure", keys: { hostKey: "", authorizedKey: "" }, programs: "http://lab.test/ssh/" });
			await until("configured");
			send({ type: "open", id: 1 });
			const write = await until("write");
			expect(write).toEqual({ type: "write", id: 1, data: Uint8Array.of(1, 2, 3) });
			expect(chunk.byteLength).toBe(0);
		} finally {
			stop();
			port2.close();
		}
	});
});
