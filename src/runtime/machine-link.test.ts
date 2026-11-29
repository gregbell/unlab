import { afterEach, describe, expect, test, vi } from "vitest";
import { Mux, Refused } from "../streams/index.ts";
import { type Channel, type LinkTarget, MachineLink } from "./machine-link.ts";

class FakeChannel implements Channel {
	binaryType: BinaryType = "arraybuffer";
	closed = false;
	readonly sent: Uint8Array<ArrayBuffer>[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { readonly data: ArrayBuffer }) => void) | null = null;
	onclose: (() => void) | null = null;

	constructor(readonly url: string) {}

	send(bytes: Uint8Array<ArrayBuffer>): void {
		this.sent.push(bytes);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.onclose?.();
	}
}

const TARGET: LinkTarget = {
	url: "ws://127.0.0.1:27122",
	token: "secret",
	programs: "http://127.0.0.1:5173/ssh",
};

const TARGET_B: LinkTarget = {
	url: "ws://127.0.0.1:27123",
	token: "other",
	programs: "http://127.0.0.1:5173/ssh",
};

afterEach(() => {
	vi.useRealTimers();
});

describe("MachineLink", () => {
	test("unlinking cancels the pending redial timer instead of leaving a stale timer queued", () => {
		vi.useFakeTimers();
		const channels: FakeChannel[] = [];
		const link = new MachineLink({
			n: 1,
			name: "node1",
			gateway: undefined,
			dial(url) {
				const ch = new FakeChannel(url);
				channels.push(ch);
				return ch;
			},
			programs: () => Promise.reject(new Error("unused")),
		});

		link.link(TARGET);
		expect(channels).toHaveLength(1);

		channels[0].close();
		expect(vi.getTimerCount()).toBe(1);

		link.link(null);
		expect(vi.getTimerCount()).toBe(0);

		// Re-linking to another target before the old timer would have fired dials once.
		link.link(TARGET_B);
		expect(channels).toHaveLength(2);
		vi.advanceTimersByTime(5000);
		expect(channels).toHaveLength(2);
	});

	test("fail() refuses an incoming stream that was waiting for the guest to become ready", async () => {
		let channel: FakeChannel | undefined;
		const link = new MachineLink({
			n: 1,
			name: "node1",
			gateway: undefined,
			dial(url) {
				channel = new FakeChannel(url);
				return channel;
			},
			programs: () => Promise.reject(new Error("unused")),
		});

		link.link(TARGET);
		const ch = channel as FakeChannel;
		const cliMux = new Mux({
			dialled: false,
			send: (bytes) =>
				ch.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }),
			asked: () => {},
		});
		const origSend = ch.send.bind(ch);
		ch.send = (bytes) => {
			origSend(bytes);
			cliMux.receive(bytes);
		};

		const opening = cliMux.open({ kind: "port", port: 80 });
		link.fail("boot failed");
		await expect(opening).rejects.toEqual(new Refused("boot failed"));
	});
});
