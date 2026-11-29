import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { Core, request, watch } from "./core.ts";
import { socketPath } from "./keys.ts";

let dir: string | undefined;
const prevConfig = process.env.UNLAB_CONFIG;

function withTempConfig(): string {
	dir = mkdtempSync(join(tmpdir(), "unlab-core-test-"));
	process.env.UNLAB_CONFIG = dir;
	return dir;
}

function listenUnix(server: Server, path: string): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	server.listen(path, () => resolve());
	return promise;
}

afterEach(() => {
	if (prevConfig === undefined) delete process.env.UNLAB_CONFIG;
	else process.env.UNLAB_CONFIG = prevConfig;
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

describe("Core local socket malformed JSON and closed-socket handling", () => {
	test("Core rejects a malformed request without crashing and stays responsive", async () => {
		withTempConfig();
		const core = new Core({
			port: 0,
			origins: ["http://localhost"],
			lan: false,
			log: false,
			command: ["node", "cli.mjs"],
		});
		await core.start();
		try {
			const badReply = Promise.withResolvers<string>();
			const client = connect(socketPath());
			let data = "";
			client.on("data", (chunk) => {
				data += chunk.toString();
			});
			client.on("close", () => badReply.resolve(data));
			client.on("error", badReply.reject);
			client.write('{"not valid json\n{"type":"status"}\n');

			expect(JSON.parse((await badReply.promise).trim())).toEqual({ type: "error", message: "Malformed request." });

			const status = await request<{ linked: boolean }>({ type: "status" });
			expect(status.linked).toBe(false);
		} finally {
			core.stop();
		}
	});

	test("request() rejects on malformed reply and ignores a late ask answer on a closed socket", async () => {
		withTempConfig();
		const sock = socketPath();

		let mode: "malformed" | "ask-close" = "malformed";
		let serverSocket: Socket | undefined;
		const asked = Promise.withResolvers<void>();
		const server = createServer((socket) => {
			serverSocket = socket;
			socket.once("data", () => {
				if (mode === "malformed") {
					socket.write('{bad reply\n{"type":"ok","value":1}\n');
				} else {
					socket.write(
						`${JSON.stringify({ type: "ask", asking: { question: "Proceed?", detail: "", actionLabel: "Yes" } })}\n`,
					);
				}
			});
		});
		await listenUnix(server, sock);
		try {
			await expect(request({ type: "status" })).rejects.toThrow("The CLI sent a malformed reply.");

			mode = "ask-close";
			const answer = Promise.withResolvers<boolean>();
			const pending = request(
				{ type: "status" },
				{
					ask: () => {
						asked.resolve();
						return answer.promise;
					},
				},
			);
			await asked.promise;
			serverSocket?.destroy();
			await expect(pending).rejects.toThrow("The CLI quit before it answered.");
			answer.resolve(true);
			await Promise.resolve();
		} finally {
			server.close();
		}
	});

	test("watch() closes without throwing and drops later lines in the same chunk after a malformed line", async () => {
		withTempConfig();
		const sock = socketPath();

		const server = createServer((socket) => {
			socket.once("data", () => {
				socket.write('{bad notice\n{"type":"notice","notice":{"kind":"unlinked"}}\n');
			});
		});
		await listenUnix(server, sock);
		try {
			const notices: unknown[] = [];
			const gone = Promise.withResolvers<void>();
			const stop = await watch(
				(n) => notices.push(n),
				() => gone.resolve(),
			);
			await gone.promise;
			expect(notices).toEqual([]);
			stop();
		} finally {
			server.close();
		}
	});
});
