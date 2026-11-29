import { afterEach, describe, expect, test, vi } from "vitest";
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

afterEach(() => {
	vi.useRealTimers();
});

describe("MachineLink", () => {
	test("unlinking cancels any pending redial timer", () => {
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

		// Simulate unexpected close -> schedules redial timer.
		channels[0].close();
		expect(channels).toHaveLength(1);

		// Unlink before redial fires -> timer is cleared and no second dial happens.
		link.link(null);
		vi.advanceTimersByTime(5000);
		expect(channels).toHaveLength(1);
	});

	test("fail() settles guest readiness without unhandled rejections", async () => {
		const link = new MachineLink({
			n: 1,
			name: "node1",
			gateway: undefined,
			dial: (url) => new FakeChannel(url),
			programs: () => Promise.reject(new Error("unused")),
		});

		link.fail("boot failed");
		// Calling fail/ready again is a safe no-op.
		link.fail("second failure");
		await Promise.resolve();
	});
});
