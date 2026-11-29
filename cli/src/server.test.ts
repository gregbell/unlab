import { describe, expect, test } from "vitest";
import { WebSocket } from "ws";
import { LAB_PATH, machinePath, PROTOCOL } from "../../src/streams/index.ts";
import { LinkServer } from "./server.ts";

function waitForClose(ws: WebSocket): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	ws.once("close", () => resolve());
	return promise;
}

function waitForOpen(ws: WebSocket): Promise<void> {
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	ws.once("open", () => resolve());
	ws.once("error", reject);
	return promise;
}

function waitForMessage(ws: WebSocket): Promise<Buffer> {
	const { promise, resolve } = Promise.withResolvers<Buffer>();
	ws.once("message", (data) => resolve(Buffer.from(data as Buffer)));
	return promise;
}

describe("LinkServer malformed frame handling", () => {
	test("closes lab sockets on malformed JSON or wrong-shape arrays and refuses bad machine OPEN frames", async () => {
		const linked = Promise.withResolvers<void>();
		const server = new LinkServer({
			origins: ["http://localhost"],
			on: {
				linked(yes) {
					if (yes) linked.resolve();
				},
				machines() {},
				refused() {},
				asked() {},
				tools() {},
			},
		});
		const port = await server.listen(0);
		try {
			const labUrl = `ws://127.0.0.1:${port}${LAB_PATH}`;

			const badHello = new WebSocket(labUrl, { headers: { origin: "http://localhost" } });
			await waitForOpen(badHello);
			const helloClosed = waitForClose(badHello);
			badHello.send("{bad json");
			await helloClosed;

			const badFollowup = new WebSocket(labUrl, { headers: { origin: "http://localhost" } });
			await waitForOpen(badFollowup);
			const firstReply = waitForMessage(badFollowup);
			badFollowup.send(JSON.stringify({ type: "hello", protocol: PROTOCOL }));
			await firstReply;
			const followupClosed = waitForClose(badFollowup);
			badFollowup.send("not json at all");
			await followupClosed;

			const lab = new WebSocket(labUrl, { headers: { origin: "http://localhost" } });
			await waitForOpen(lab);
			const helloReply = waitForMessage(lab);
			lab.send(JSON.stringify({ type: "hello", protocol: PROTOCOL }));
			const hello = JSON.parse((await helloReply).toString()) as { token: string };
			lab.send(JSON.stringify({ type: "machines", machines: [] }));
			await linked.promise;

			const machine = new WebSocket(`ws://127.0.0.1:${port}${machinePath(hello.token, 1, "node1")}`, {
				headers: { origin: "http://localhost" },
			});
			await waitForOpen(machine);
			const refused = waitForMessage(machine);
			const badPayload = Buffer.from("{bad json");
			const badOpen = Buffer.alloc(5 + badPayload.length);
			badOpen[0] = 1;
			badOpen.writeUInt32LE(1, 1);
			badPayload.copy(badOpen, 5);
			machine.send(badOpen);
			const reply = await refused;
			expect(reply[0]).toBe(3);
			expect(reply.readUInt32LE(1)).toBe(1);
			expect(reply.subarray(5).toString()).toBe("Malformed stream request.");

			const labClosed = waitForClose(lab);
			lab.send(JSON.stringify({ type: "tools" }));
			await labClosed;
		} finally {
			server.close();
		}
	});
});
