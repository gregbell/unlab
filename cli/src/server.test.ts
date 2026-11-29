import { describe, test } from "vitest";
import { WebSocket } from "ws";
import { LAB_PATH, PROTOCOL } from "../../src/streams/index.ts";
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

describe("LinkServer malformed JSON handling", () => {
	test("closes sockets sending malformed JSON without crashing the server", async () => {
		const server = new LinkServer({
			origins: ["http://localhost"],
			on: {
				linked() {},
				machines() {},
				refused() {},
				asked() {},
				tools() {},
			},
		});
		const port = await server.listen(0);
		try {
			const url = `ws://127.0.0.1:${port}${LAB_PATH}`;

			// Malformed hello frame closes cleanly.
			const badHello = new WebSocket(url, { headers: { origin: "http://localhost" } });
			await waitForOpen(badHello);
			const helloClosed = waitForClose(badHello);
			badHello.send("{bad json");
			await helloClosed;

			// Valid hello followed by malformed subsequent frame closes cleanly.
			const badFollowup = new WebSocket(url, { headers: { origin: "http://localhost" } });
			await waitForOpen(badFollowup);
			const firstReply = Promise.withResolvers<void>();
			badFollowup.once("message", () => firstReply.resolve());
			badFollowup.send(JSON.stringify({ type: "hello", protocol: PROTOCOL }));
			await firstReply.promise;

			const followupClosed = waitForClose(badFollowup);
			badFollowup.send("not json at all");
			await followupClosed;
		} finally {
			server.close();
		}
	});
});
