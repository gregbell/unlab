import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import {
	arpPacket,
	arpReply,
	arpRequest,
	BROADCAST,
	eth,
	ip,
	ipv4Packet,
	mac,
	NAMES,
	ping,
	routedPing,
} from "../../test/support/frames.ts";
import { port0 } from "../../test/support/ports.ts";
import { type MachineName, type PortNo, parseSwitchName, type SwitchName } from "../model/index.ts";
import { type CaptureFilter, compileFilter, type Flood, type NameBook, type NicNo, NO_NAMES } from "../net/index.ts";
import { type CaptureLog, createCaptureLog } from "./log.ts";
import { formatCounters } from "./rows.ts";

const bit = (p: number) => 1 << (p - 1);

function setup(limit = 10_000) {
	let clock = 0;
	const queue: (() => void)[] = [];
	const log = createCaptureLog({
		limit,
		now: () => clock,
		schedule: (fn) => queue.push(fn),
		names: () => NAMES,
	});
	const frame = (bytes: Uint8Array, from: PortNo, to: number, flood: Flood | null = null) =>
		log.appendFrame({ switch: "switch0", from, to, flood, frame: bytes });
	const at = (ms: number) => {
		clock = ms;
	};
	const flush = () => {
		for (const fn of queue.splice(0)) fn();
	};
	return { log, frame, at, flush, queue };
}

const filter = (source: string): CaptureFilter => {
	const r = compileFilter(source, NAMES);
	if (!r.ok) throw new Error(r.error.message);
	return r.filter;
};
const seqs = (log: CaptureLog) => log.window(0, log.matchCount).map((r) => r.seq);
const notes = (log: CaptureLog) => log.tail(log.matchCount).map((r) => (r.kind === "frame" ? r.note : r.text));

describe("rows", () => {
	test("a frame row shows time in seconds, protocol, route, length and decode", () => {
		const { log, frame, at } = setup();
		at(1234.5);
		frame(ping(1, 2), 1, bit(2));
		expect(log.tail(1)).toEqual([
			{
				kind: "frame",
				seq: 1,
				time: "1.23",
				proto: "ICMP",
				from: { kind: "machine", n: 1, name: "node1" },
				to: { kind: "machine", n: 2, name: "node2" },
				len: 98,
				info: "echo request seq 1, 64 bytes",
				note: null,
			},
		]);
	});

	test("broadcast reads everyone; an address the lab cannot name is raw", () => {
		const { log, frame } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		const outsider = Uint8Array.of(0x02, 0, 0, 0, 0, 9);
		frame(eth(BROADCAST, outsider, 0x0800, ipv4Packet(0x0a000202, 0xffffffff, 17, [0, 68, 0, 67, 0, 8, 0, 0])), 4, 0);
		const [arp, dhcp] = log.tail(2);
		expect(arp).toMatchObject({ from: { kind: "machine", n: 1, name: "node1" }, to: { kind: "everyone" } });
		expect(dhcp).toMatchObject({ from: { kind: "raw", text: "10.0.2.2:68" }, to: { kind: "everyone" } });
	});

	test("an outsider's MAC carrying an address the lab set is named by it", () => {
		const { log, frame } = setup();
		const outsider = Uint8Array.of(0x02, 0, 0, 0, 0, 9);
		frame(eth(mac(2), outsider, 0x0800, ipv4Packet(0x0a58000d, 0x0a58000c, 1, [8, 0, 0, 0, 0, 1, 0, 1])), 5, bit(2));
		expect(log.tail(1)[0]).toMatchObject({
			from: { kind: "machine", n: 3, name: "node3" },
			to: { kind: "machine", n: 2, name: "node2" },
		});
	});

	test("a row keeps the name its machine had when a newer one is called that", () => {
		const called = (n: number): NameBook => ({ ...NO_NAMES, names: new Map([[n, "web" as MachineName]]) });
		let names = called(2);
		const log = createCaptureLog({ schedule: (fn) => fn(), now: () => 0, names: () => names });
		const append = () => {
			log.appendFrame({ switch: "switch0", from: 1, to: bit(2), flood: null, frame: ping(1, 2) });
			log.appendFrame({ switch: "switch0", from: 1, to: bit(5), flood: null, frame: ping(1, 5) });
		};
		append();
		names = called(5);
		append();
		const shown = () => log.tail(10).map((row) => row.kind === "frame" && row.to);
		const first = [
			{ kind: "machine", n: 2, name: "web" },
			{ kind: "machine", n: 5, name: "node5" },
		];
		const then = [
			{ kind: "machine", n: 2, name: "node2" },
			{ kind: "machine", n: 5, name: "web" },
		];
		expect(shown()).toEqual([...first, ...then]);
		const compiled = compileFilter("web", names);
		if (compiled.ok) log.setFilter(compiled.filter);
		expect(shown()).toEqual([first[0], then[1]]);
	});

	test("a row keeps the name it had when a newer machine is given the address", () => {
		const address = 0x0a010001;
		const at = (n: number, nic: NicNo): NameBook => ({ ...NO_NAMES, addresses: new Map([[address, { n, nic }]]) });
		let names = at(1, 0);
		const log = createCaptureLog({ schedule: (fn) => fn(), now: () => 0, names: () => names });
		const outsider = Uint8Array.of(0x02, 0, 0, 0, 0, 9);
		const frame = eth(mac(7), outsider, 0x0800, ipv4Packet(address, 0x08080808, 1, [8, 0, 0, 0, 0, 1, 0, 1]));
		const append = () => log.appendFrame({ switch: "switch0", from: 5, to: 0, flood: null, frame });
		append();
		names = NO_NAMES;
		append();
		names = at(4, 1);
		append();
		expect(log.tail(3).map((row) => row.kind === "frame" && row.from)).toEqual([
			{ kind: "machine", n: 1, name: "node1" },
			{ kind: "raw", text: "10.1.0.1" },
			{ kind: "machine", n: 4, name: "node4" },
		]);
		for (const [term, matching] of [
			["node1", [1]],
			["node4", [3]],
			["10.1.0.1", [1, 2, 3]],
		] as const) {
			log.setFilter(filter(term));
			expect(seqs(log)).toEqual(matching);
		}
	});

	test("link rows say which port changed and who did it", () => {
		const { log, at } = setup();
		at(2000);
		log.appendLink({ port: port0(3), machine: "node3", nic: 0, up: false, cause: "agent" });
		log.appendLink({ port: port0(3), machine: "node3", nic: 0, up: true, cause: "bar" });
		log.appendLink({ port: port0(5), machine: "node5", nic: 0, up: false, cause: "runtime" });
		expect(log.tail(3)).toEqual([
			{
				kind: "link",
				seq: 1,
				time: "2.00",
				port: 3,
				up: false,
				text: "port 3 link down",
				cause: "Cable to node3 cut by the agent.",
			},
			{
				kind: "link",
				seq: 2,
				time: "2.00",
				port: 3,
				up: true,
				text: "port 3 link up",
				cause: "Cable to node3 reconnected by you.",
			},
			{
				kind: "link",
				seq: 3,
				time: "2.00",
				port: 5,
				up: false,
				text: "port 5 link down",
				cause: "Cable to node5 cut by the lab.",
			},
		]);
	});
});

describe("several switches", () => {
	const lan = parseSwitchName("lan") as SwitchName;
	const log = () => {
		const made = createCaptureLog({
			schedule: (fn) => fn(),
			now: () => 0,
			rowNames: { switchLabel: (on) => on },
		});
		made.appendFrame({ switch: "switch0", from: 1, to: 0b110, flood: "group", frame: arpRequest(1, 2) });
		made.appendFrame({ switch: lan, from: 1, to: 0b100, flood: "unknown", frame: ping(1, 2) });
		made.appendFrame({ switch: lan, from: 1, to: 0, flood: "group", frame: arpRequest(1, 2) });
		made.appendLink({ port: { switch: lan, port: 3 }, machine: "node2", nic: 0, up: false, cause: "bar" });
		return made
			.tail(4)
			.map((row) =>
				row.kind === "frame" ? [row.switch, row.in, row.out, row.note] : [row.kind === "link" && row.switch, row.text],
			);
	};

	test("are named by their rows, with the port that a frame came in by and those it went out of", () => {
		expect(log()).toEqual([
			["switch0", 1, [2, 3], "flooded to switch0 ports 2 and 3"],
			["lan", 1, [3], "unknown destination, flooded to lan port 3"],
			["lan", 1, [], "flooded, no other lan port is up"],
			["lan", "lan port 3 link down"],
		]);
	});

	test("are in the order that they carried the frames, which can all have one time", () => {
		const made = createCaptureLog({ schedule: (fn) => fn(), now: () => 0, rowNames: { switchLabel: (on) => on } });
		const carried = [lan, "switch0", lan, lan, "switch0"] as const;
		for (const on of carried) made.appendFrame({ switch: on, from: 1, to: 2, flood: null, frame: ping(1, 2) });
		for (const rows of [made.tail(5), made.window(0, 5)]) {
			expect(rows.map((row) => [row.seq, row.time, row.kind === "frame" && row.switch])).toEqual(
				carried.map((on, i) => [i + 1, "0.00", on]),
			);
		}
	});
});

describe("a machine with several NICs", () => {
	const named = () => {
		const log = createCaptureLog({
			schedule: (fn) => fn(),
			now: () => 0,
			rowNames: { severalNics: (name) => name === "node2" },
		});
		const route = (bytes: Uint8Array) => {
			log.appendFrame({ switch: "switch0", from: 1, to: 0, flood: null, frame: bytes });
			const row = log.tail(1)[0];
			return row.kind === "frame" ? [row.from, row.to] : [];
		};
		return { log, route };
	};

	test("is named with its NIC at each hop, and a machine with one is not", () => {
		const { route } = named();
		expect(route(routedPing(mac(1), mac(2), 1, 3))).toEqual([
			{ kind: "machine", n: 1, name: "node1" },
			{ kind: "machine", n: 2, name: "node2", nic: "eth0" },
		]);
		expect(route(routedPing(mac(2, 1), mac(3), 1, 3))).toEqual([
			{ kind: "machine", n: 2, name: "node2", nic: "eth1" },
			{ kind: "machine", n: 3, name: "node3" },
		]);
	});

	test("that is gone still names every NIC past eth0", () => {
		const { route } = named();
		expect(route(routedPing(mac(4, 1), mac(4), 4, 4))).toEqual([
			{ kind: "machine", n: 4, name: "node4", nic: "eth1" },
			{ kind: "machine", n: 4, name: "node4" },
		]);
	});

	test("has its NIC in its link rows", () => {
		const { log } = named();
		log.appendLink({ port: port0(2), machine: "node2", nic: 0, up: false, cause: "bar" });
		log.appendLink({ port: port0(3), machine: "node2", nic: 1, up: true, cause: "agent" });
		log.appendLink({ port: port0(1), machine: "node1", nic: 0, up: false, cause: "bar" });
		expect(log.tail(3).map((row) => (row.kind === "link" ? row.cause : ""))).toEqual([
			"Cable to node2:eth0 cut by you.",
			"Cable to node2:eth1 reconnected by the agent.",
			"Cable to node1 cut by you.",
		]);
	});
});

test("a cable that is moved is unplugged and plugged in, and not cut or reconnected", () => {
	const { log } = setup();
	const moved = { machine: "node1", nic: 0, cause: "agent", plug: true } as const;
	log.appendLink({ ...moved, port: port0(1), up: false });
	log.appendLink({ ...moved, port: port0(5), up: true });
	expect(log.tail(2)).toMatchObject([
		{ text: "port 1 link down", cause: "Cable to node1 unplugged by the agent." },
		{ text: "port 5 link up", cause: "Cable to node1 plugged in by the agent." },
	]);
});

test("a cable that is moved while its link is down says why, and that it stays down", () => {
	const { log } = setup();
	const move = (way: "in" | "out", cut: boolean, machine: "off" | "booting" | "restoring" | null) =>
		log.appendLink({ port: port0(2), machine: "node1", nic: 0, up: false, cause: "bar", dead: { way, cut, machine } });
	move("out", true, null);
	move("in", true, null);
	move("out", false, "off");
	move("in", true, "off");
	move("out", false, "booting");
	move("out", false, "restoring");
	expect(log.tail(6).map((row) => (row.kind === "link" ? [row.text, row.up, row.cause] : []))).toEqual([
		["port 2 link down", false, "Cut cable to node1 unplugged by you."],
		["port 2 link down", false, "Cut cable to node1 plugged in by you."],
		["port 2 link down", false, "Cable to node1, which is off, unplugged by you."],
		["port 2 link down", false, "Cut cable to node1, which is off, plugged in by you."],
		["port 2 link down", false, "Cable to node1, which is booting, unplugged by you."],
		["port 2 link down", false, "Cable to node1, which is being restored, unplugged by you."],
	]);
});

test("a link the lab raises is a machine plugging in at boot, not a reconnect", () => {
	const { log } = setup();
	log.appendLink({ port: port0(1), machine: "node1", nic: 0, up: true, cause: "runtime" });
	expect(log.tail(1)[0]).toMatchObject({ text: "port 1 link up", cause: "Cable to node1 plugged in by the lab." });
	log.appendLink({ port: port0(1), machine: "node1", nic: 0, up: false, cause: "power" });
	log.appendLink({ port: port0(1), machine: "node1", nic: 0, up: true, cause: "power" });
	expect(log.tail(2)).toMatchObject([
		{ text: "port 1 link down", cause: "node1 stopped." },
		{ text: "port 1 link up", cause: "node1 booted." },
	]);
});

describe("annotations", () => {
	test("say what the switch did beyond forwarding", () => {
		const { log, frame } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		frame(arpRequest(1, 3), 1, bit(2) | bit(3), "group");
		frame(ping(1, 2), 1, bit(2), "unknown");
		frame(ping(1, 2), 1, bit(2) | bit(3) | bit(4), "unknown");
		frame(ping(1, 3), 1, 0, "unknown");
		frame(ping(1, 2), 1, bit(2));
		expect(notes(log)).toEqual([
			"flooded to port 2",
			"flooded to ports 2 and 3",
			"unknown destination, flooded to port 2",
			"unknown destination, flooded to ports 2, 3 and 4",
			"unknown destination, flooded, no other port is up",
			null,
		]);
	});

	test("an ARP request unanswered for a second gets no reply on the next sweep", () => {
		const { log, frame, at } = setup();
		at(100);
		frame(arpRequest(1, 9), 1, bit(2), "group");
		const before = log.revision;
		log.sweep(1099);
		expect(notes(log)).toEqual(["flooded to port 2"]);
		expect(log.revision).toBe(before);
		log.sweep(1100);
		expect(notes(log)).toEqual(["flooded to port 2 · no reply"]);
		expect(log.revision).toBeGreaterThan(before);
	});

	test("an answered request never gets no reply", () => {
		const { log, frame, at } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		at(400);
		frame(arpReply(2, 1), 2, bit(1));
		log.sweep(5000);
		expect(notes(log)).toEqual(["flooded to port 2", null]);
	});

	test("a reply answers only the request it matches", () => {
		const { log, frame, at } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		frame(arpRequest(1, 3), 1, bit(2), "group");
		at(10);
		frame(arpReply(3, 1), 2, bit(1));
		log.sweep(1000);
		expect(notes(log)).toEqual(["flooded to port 2 · no reply", "flooded to port 2", null]);
	});

	test("every unanswered retry is marked", () => {
		const { log, frame, at } = setup();
		for (const t of [0, 1000, 2000]) {
			at(t);
			frame(arpRequest(1, 9), 1, 0, "group");
		}
		log.sweep(2500);
		expect(notes(log)).toEqual([
			"flooded, no other port is up · no reply",
			"flooded, no other port is up · no reply",
			"flooded, no other port is up",
		]);
	});

	test("a gratuitous announcement asks nothing, so it is never no reply", () => {
		const { log, frame } = setup();
		frame(arpRequest(1, 1, 0x0a58000b), 1, bit(2), "group");
		log.sweep(5000);
		expect(notes(log)).toEqual(["flooded to port 2"]);
	});

	test("a question asked again is answered from the reply on, and again only by another", () => {
		const { log, frame, at } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		frame(arpRequest(1, 2), 1, bit(2), "group");
		at(500);
		frame(arpReply(2, 1), 2, bit(1));
		frame(arpRequest(1, 2), 1, bit(2), "group");
		log.sweep(1400);
		at(1450);
		log.sweep(1500);
		expect(notes(log)).toEqual(["flooded to port 2", "flooded to port 2", null, "flooded to port 2 · no reply"]);
	});

	test("a request evicted or cleared before its sweep is forgotten", () => {
		const { log, frame } = setup(2);
		frame(arpRequest(1, 9), 1, 0, "group");
		frame(ping(1, 2), 1, bit(2));
		frame(ping(1, 2), 1, bit(2));
		frame(arpRequest(1, 8), 1, 0, "group");
		log.clear();
		log.sweep(5000);
		expect(log.size).toBe(0);
	});
});

describe("a storm of ARP with no sweep, as in a tab that is hidden", () => {
	setFlagsFromString("--expose-gc");
	const collect = runInNewContext("gc") as () => void;

	test("keeps no request that has left the buffer", async () => {
		const { log, frame } = setup(100);
		const held = Array.from({ length: 1000 }, () => {
			const bytes = arpRequest(1, 9);
			frame(bytes, 1, bit(2), "group");
			return new WeakRef(bytes);
		});
		// A WeakRef is held to the end of the task that made it.
		await new Promise((resolve) => setTimeout(resolve));
		collect();
		expect(held.filter((ref) => ref.deref()).length).toBe(100);
		log.sweep(1000);
		expect(notes(log)).toEqual(new Array(100).fill("flooded to port 2 · no reply"));
	});

	test("grows with neither the questions nor the replies", () => {
		const { log, frame } = setup(100);
		const used = () => {
			collect();
			return process.memoryUsage().heapUsed;
		};
		const storm = (from: number) => {
			for (let i = from; i < from + 50_000; i++) {
				frame(arpRequest(1, 9, 0x0b000000 + i), 1, bit(2), "group");
				frame(eth(mac(1), mac(2), 0x0806, arpPacket(2, mac(2), 0x0c000000 + i, mac(1), ip(1))), 2, bit(1));
			}
		};
		storm(0);
		const before = used();
		storm(50_000);
		expect((used() - before) / 2 ** 20).toBeLessThan(4);
		expect(log.size).toBe(100);
	});
});

describe("pause and clear", () => {
	test("pause stops adding rows while the counters keep running", () => {
		const { log, frame } = setup();
		frame(ping(1, 2), 1, bit(2));
		log.setPaused(true);
		frame(ping(1, 2), 1, bit(2));
		log.appendLink({ port: port0(2), machine: "node2", nic: 0, up: false, cause: "button" });
		expect(log.size).toBe(1);
		expect(log.counters).toEqual({ in: 2, delivered: 2, flooded: 0 });
		log.setPaused(false);
		frame(ping(2, 1), 2, bit(1));
		expect(log.tail(5).map((r) => r.seq)).toEqual([1, 2]);
	});

	test("a reply that arrives while paused still answers its request", () => {
		const { log, frame } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		log.setPaused(true);
		frame(arpReply(2, 1), 2, bit(1));
		log.sweep(5000);
		expect(notes(log)).toEqual(["flooded to port 2"]);
	});

	test("clear empties the list, keeps the counters, and never reuses a seq", () => {
		const { log, frame } = setup();
		frame(ping(1, 2), 1, bit(2));
		frame(arpRequest(1, 3), 1, bit(2) | bit(3), "group");
		log.clear();
		expect([log.size, log.frameCount, log.matchCount, log.tail(8)]).toEqual([0, 0, 0, []]);
		expect(log.entry(1)).toBeNull();
		expect(formatCounters(log.counters)).toBe("2 in · 3 delivered · 1 flooded");
		frame(ping(1, 2), 1, bit(2));
		expect(log.tail(1)[0].seq).toBe(3);
	});
});

describe("filter", () => {
	test("the filtered view and its counts follow the filter", () => {
		const { log, frame } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		frame(ping(1, 2), 1, bit(2));
		log.appendLink({ port: port0(3), machine: "node3", nic: 0, up: false, cause: "agent" });
		frame(ping(2, 1, 1, 0), 2, bit(1));
		log.setFilter(filter("icmp"));
		expect([log.matchCount, log.matchedFrames, log.frameCount, log.size]).toEqual([3, 2, 3, 4]);
		expect(seqs(log)).toEqual([2, 3, 4]);
		frame(ping(1, 2, 2), 1, bit(2));
		frame(arpRequest(2, 1), 2, bit(1), "group");
		expect(seqs(log)).toEqual([2, 3, 4, 5]);
		log.setFilter(filter("port:2"));
		expect(seqs(log)).toEqual([1, 2, 4, 5, 6]);
	});

	test("window and indexOf address the filtered view", () => {
		const { log, frame } = setup();
		for (let i = 0; i < 6; i++) frame(i % 2 ? ping(1, 2) : arpRequest(1, 2), 1, bit(2));
		log.setFilter(filter("arp"));
		expect(log.window(1, 2).map((r) => r.seq)).toEqual([3, 5]);
		expect(log.window(2, 10).map((r) => r.seq)).toEqual([5]);
		expect(log.tail(2).map((r) => r.seq)).toEqual([3, 5]);
		expect([log.indexOf(5), log.indexOf(4), log.indexOf(99)]).toEqual([2, -1, -1]);
	});
});

describe("the ring", () => {
	test("keeps the newest entries up to its limit", () => {
		const { log, frame } = setup(3);
		for (let i = 1; i <= 5; i++) frame(ping(1, 2, i), 1, bit(2));
		expect(log.size).toBe(3);
		expect(log.entry(2)).toBeNull();
		expect(log.entry(3)).toMatchObject({ kind: "frame", seq: 3 });
		expect(log.tail(10).map((r) => r.seq)).toEqual([3, 4, 5]);
		expect(Array.from(log.frames(), (e) => e.seq)).toEqual([3, 4, 5]);
	});

	test("says until when it has let entries go, to make room or by clear", () => {
		const { log, frame, at } = setup(3);
		for (let i = 1; i <= 3; i++) {
			at(i * 100);
			frame(ping(1, 2, i), 1, bit(2));
		}
		expect(log.expiredThrough).toBe(Number.NEGATIVE_INFINITY);
		at(400);
		frame(ping(1, 2, 4), 1, bit(2));
		at(500);
		frame(ping(1, 2, 5), 1, bit(2));
		expect(log.expiredThrough).toBe(200);
		log.clear();
		expect(log.expiredThrough).toBe(500);
	});

	test("frames() ignores the filter and skips link rows", () => {
		const { log, frame } = setup();
		frame(arpRequest(1, 2), 1, bit(2), "group");
		log.appendLink({ port: port0(2), machine: "node2", nic: 0, up: false, cause: "bar" });
		frame(ping(1, 2), 1, bit(2));
		log.setFilter(filter("icmp"));
		expect(Array.from(log.frames(), (e) => e.seq)).toEqual([1, 3]);
	});
});

describe("notification", () => {
	test("subscribers hear at most once per scheduled flush", () => {
		const { log, frame, flush, queue } = setup();
		let calls = 0;
		const off = log.subscribe(() => calls++);
		for (let i = 0; i < 50; i++) frame(ping(1, 2), 1, bit(2));
		expect(queue.length).toBe(1);
		flush();
		expect(calls).toBe(1);
		flush();
		expect(calls).toBe(1);
		log.appendLink({ port: port0(1), machine: "node1", nic: 0, up: false, cause: "bar" });
		flush();
		expect(calls).toBe(2);
		off();
		frame(ping(1, 2), 1, bit(2));
		flush();
		expect(calls).toBe(2);
	});

	test("the revision moves with every change a reader can see", () => {
		const { log, frame } = setup();
		const revisions = [log.revision];
		frame(ping(1, 2), 1, bit(2));
		revisions.push(log.revision);
		log.setFilter(filter("arp"));
		revisions.push(log.revision);
		log.clear();
		revisions.push(log.revision);
		expect(new Set(revisions).size).toBe(4);
	});
});
