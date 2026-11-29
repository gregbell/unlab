import { describe, expect, it } from "vitest";
import {
	arpReply,
	arpRequest,
	eth,
	ip,
	ipv4Packet,
	mac,
	NAMES,
	ping,
	routedPing,
	tcpSegment,
	udpSegment,
} from "../../../test/support/frames.ts";
import type { FrameEntry } from "../../capture/index.ts";
import { type PortNo, parseSwitchName, type SwitchName } from "../../model/index.ts";
import { bridgeIdOf, encodeBpdu, NO_NAMES } from "../../net/index.ts";
import { frameDetail, type LabNames, type Named } from "./frame-detail-model.ts";

const ports = (mask: readonly PortNo[]): number => mask.reduce((m, p) => m | (1 << (p - 1)), 0);

function entry(bytes: Uint8Array, fields: Partial<Omit<FrameEntry, "kind" | "bytes">> = {}): FrameEntry {
	return {
		kind: "frame",
		seq: 189,
		t: 1_618_520,
		switch: "switch0",
		from: 1,
		to: 0,
		flood: null,
		looped: false,
		names: NAMES,
		noReply: false,
		vlan: 1,
		tagged: 0,
		dropped: [],
		...fields,
		bytes,
	};
}

const only = (n: number): Named => ({ n, label: `node${n}` });

/** Machines with one NIC, each holding the port of its own number. */
const machinesTo = (last: number): LabNames => ({
	holder: ({ port }) => (port <= last ? only(port) : null),
	carries: () => true,
	severalNics: () => false,
	switchLabel: () => null,
});
const holder = machinesTo(3);

describe("frameDetail", () => {
	it("heads the frame with its number, size, time and ingress port", () => {
		const d = frameDetail(entry(arpRequest(1, 3)), holder);
		expect(d.title).toBe("frame 189");
		expect(d.summary).toBe("42 bytes · 1618.52 s · in on port 1");
	});

	it("decodes the ethernet II header, naming broadcast and lab machines", () => {
		const d = frameDetail(entry(arpRequest(1, 3)), holder);
		expect(d.groups[0]).toEqual({
			title: "ethernet II",
			fields: [
				{ label: "destination", value: "ff:ff:ff:ff:ff:ff", who: { kind: "everyone" } },
				{ label: "source", value: "52:54:00:88:00:0b", who: { kind: "machine", ...only(1) } },
				{ label: "type", value: "0x0806 ARP", who: null },
			],
		});
	});

	it("names an address by whose it was when the frame was captured, in its field and its bytes", () => {
		const names = { ...NO_NAMES, addresses: new Map([[ip(3), { n: 7, nic: 1 as const }]]) };
		const who = (names: FrameEntry["names"]) => {
			const d = frameDetail(entry(arpRequest(1, 3), { names }), holder);
			const target = d.groups[1].fields.find((f) => f.label === "target ip")?.who;
			const bytes = d.dump.flatMap((row) => row.runs).find((r) => r.text === "0a 58 00 0d")?.n;
			return [target, bytes];
		};
		expect(who(names)).toEqual([{ kind: "machine", ...only(7) }, 7]);
		expect(who(NO_NAMES)).toEqual([null, undefined]);
	});

	it("decodes an ARP request as the group under ethernet", () => {
		const d = frameDetail(entry(arpRequest(1, 3)), holder);
		expect(d.groups[1]).toEqual({
			title: "arp request",
			fields: [
				{ label: "sender mac", value: "52:54:00:88:00:0b", who: { kind: "machine", ...only(1) } },
				{ label: "sender ip", value: "10.88.0.11", who: { kind: "machine", ...only(1) } },
				{ label: "target mac", value: "00:00:00:00:00:00", who: null },
				{ label: "target ip", value: "10.88.0.13", who: { kind: "machine", ...only(3) } },
			],
		});
		expect(frameDetail(entry(arpReply(2, 1)), holder).groups[1]?.title).toBe("arp reply");
	});

	it("decodes IPv4 and ICMP as groups under ethernet", () => {
		const d = frameDetail(entry(ping(1, 2, 5)), holder);
		expect(d.groups.map((g) => g.title)).toEqual(["ethernet II", "ipv4", "icmp echo request"]);
		expect(d.groups[1]?.fields).toEqual([
			{ label: "source", value: "10.88.0.11", who: { kind: "machine", ...only(1) } },
			{ label: "destination", value: "10.88.0.12", who: { kind: "machine", ...only(2) } },
			{ label: "ttl", value: "64", who: null },
			{ label: "protocol", value: "1 ICMP", who: null },
		]);
		expect(d.groups[2]?.fields).toEqual([
			{ label: "type", value: "8", who: null },
			{ label: "code", value: "0", who: null },
			{ label: "id", value: "1", who: null },
			{ label: "seq", value: "5", who: null },
		]);
	});

	it("names the NIC of a machine that has several", () => {
		const names: LabNames = {
			holder: ({ port }) => (port === 3 ? { n: 2, label: "node2:eth1" } : port === 1 ? only(1) : only(2)),
			carries: () => true,
			severalNics: (machine) => machine === "node2",
			switchLabel: () => null,
		};
		const d = frameDetail(entry(routedPing(mac(1), mac(2), 1, 3), { from: 1, to: ports([2]) }), names);
		expect(d.groups[0].fields.slice(0, 2).map((f) => f.who)).toEqual([
			{ kind: "machine", n: 2, label: "node2:eth0" },
			{ kind: "machine", ...only(1) },
		]);
		expect(d.did).toEqual([
			["switch0 had learned ", { n: 2, label: "node2:eth0" }, " on port 2, so it forwarded the frame there only."],
		]);
		const asked = frameDetail(entry(arpRequest(1, 3), { flood: "group", to: ports([3]) }), {
			...names,
			holder: (ref) => (ref.port <= 3 ? names.holder(ref) : null),
		});
		expect(asked.did[0]).toContainEqual({ n: 2, label: "node2:eth1" });
	});

	it("decodes UDP ports", () => {
		const frame = eth(mac(2), mac(1), 0x0800, ipv4Packet(ip(1), ip(2), 17, udpSegment(5353, 53, 12)));
		const d = frameDetail(entry(frame), holder);
		expect(d.groups[2]).toEqual({
			title: "udp",
			fields: [
				{ label: "source port", value: "5353", who: null },
				{ label: "destination port", value: "53", who: null },
				{ label: "length", value: "20", who: null },
			],
		});
	});

	it("decodes TCP ports, flags and sequence number", () => {
		const frame = eth(mac(1), mac(2), 0x0800, ipv4Packet(ip(2), ip(1), 6, tcpSegment(22, 40000, 0x12)));
		const d = frameDetail(entry(frame), holder);
		expect(d.groups[1]?.fields[3]).toEqual({ label: "protocol", value: "6 TCP", who: null });
		expect(d.groups[2]).toEqual({
			title: "tcp",
			fields: [
				{ label: "source port", value: "22", who: null },
				{ label: "destination port", value: "40000", who: null },
				{ label: "flags", value: "[S.]", who: null },
				{ label: "seq", value: "1", who: null },
			],
		});
	});

	it("names the ethertype and protocol only where it knows them, and leaves out a transport header cut short", () => {
		const other = frameDetail(entry(eth(mac(1), mac(2), 0x88cc, [1, 2, 3, 4])), holder);
		expect(other.groups.map((g) => g.title)).toEqual(["ethernet II"]);
		expect(other.groups[0].fields[2]).toEqual({ label: "type", value: "0x88cc", who: null });

		const gre = frameDetail(entry(eth(mac(1), mac(2), 0x0800, ipv4Packet(ip(2), ip(1), 47, [0, 0, 8, 0]))), holder);
		expect(gre.groups.map((g) => g.title)).toEqual(["ethernet II", "ipv4"]);
		expect(gre.groups[1]?.fields[3]).toEqual({ label: "protocol", value: "47", who: null });

		const cut = eth(mac(1), mac(2), 0x0800, ipv4Packet(ip(2), ip(1), 6, tcpSegment(22, 40000))).subarray(0, 47);
		expect(frameDetail(entry(cut), holder).groups.map((g) => g.title)).toEqual(["ethernet II", "ipv4"]);
	});

	it("decodes a spanning tree message: the length where a type would be, and its root, cost, bridge and port", () => {
		const id = (priority: number, last: number) => bridgeIdOf(priority, 0x0200_0000_0000 + last);
		const frame = encodeBpdu(
			{
				rapid: true,
				root: id(4096, 3),
				cost: 40_000,
				bridge: id(32768, 2),
				port: 0x8007,
				role: "alternate",
				proposal: false,
				agreement: true,
				learning: false,
				forwarding: false,
				topologyChange: false,
				age: 2,
				maxAge: 20,
				hello: 2,
				forwardDelay: 15,
			},
			0x0200_0000_0002,
		);
		const d = frameDetail(entry(frame), holder);
		expect(d.groups[0].fields[2]).toEqual({ label: "length", value: "39", who: null });
		expect(d.groups[1]).toEqual({
			title: "rapid spanning tree",
			fields: [
				{ label: "root", value: "4096.02:00:00:00:00:03", who: null },
				{ label: "cost", value: "40000", who: null },
				{ label: "bridge", value: "32768.02:00:00:00:00:02", who: null },
				{ label: "port", value: "7", who: null },
				{ label: "role", value: "alternate", who: null },
				{ label: "state", value: "discarding", who: null },
				{ label: "flags", value: "agreement", who: null },
				{ label: "message age", value: "2 s", who: null },
			],
		});
		expect(d.did).toEqual([["switch0's spanning tree read it. A switch sends no bridge's message on."]]);
	});

	it("says which switch did it, and who is on that switch's ports", () => {
		const lan = parseSwitchName("lan") as SwitchName;
		const names: LabNames = {
			holder: ({ switch: on, port }) => (on === lan && port >= 2 && port <= 3 ? only(port) : null),
			carries: () => true,
			severalNics: () => false,
			switchLabel: (on) => on,
		};
		const flooded = entry(arpRequest(1, 2), { switch: lan, from: 1, to: ports([2]), flood: "group" });
		expect(frameDetail(flooded, names)).toMatchObject({
			summary: expect.stringMatching(/ · in on lan port 1$/),
			did: [
				["Broadcast, so sent out every live port: delivered to ", only(2), " on lan port 2."],
				["lan port 3 was down, so ", only(3), " never saw it."],
			],
		});
		const forwarded = entry(ping(1, 2), { switch: lan, from: 1, to: ports([2]) });
		expect(frameDetail(forwarded, names).did).toEqual([
			["lan had learned ", only(2), " on lan port 2, so it forwarded the frame there only."],
		]);
	});

	describe("what switch0 did", () => {
		it("says a broadcast went out every live port, and who never saw it", () => {
			const d = frameDetail(entry(arpRequest(1, 3), { flood: "group", to: ports([2]) }), holder);
			expect(d.did).toEqual([
				["Broadcast, so sent out every live port: delivered to ", only(2), " on port 2."],
				["Port 3 was down, so ", only(3), " never saw it."],
			]);
		});

		it("lists every port a broadcast reached, with no second sentence when none was missed", () => {
			const d = frameDetail(entry(arpRequest(1, 3), { flood: "group", to: ports([2, 3]) }), holder);
			expect(d.did).toEqual([
				["Broadcast, so sent out every live port: delivered to ", only(2), " on port 2 and ", only(3), " on port 3."],
			]);
		});

		it("says when a broadcast had nowhere to go", () => {
			const d = frameDetail(entry(arpRequest(1, 2), { flood: "group", to: 0 }), machinesTo(1));
			expect(d.did).toEqual([["Broadcast, so sent out every live port, but no other port was up."]]);
		});

		it("says an unknown destination was flooded", () => {
			const d = frameDetail(entry(ping(1, 3), { flood: "unknown", to: ports([2]) }), holder);
			expect(d.did).toEqual([
				["switch0 did not know where ", only(3), " is, so it flooded the frame: delivered to ", only(2), " on port 2."],
				["Port 3 was down, so ", only(3), " never saw it."],
			]);
		});

		it("names every machine a flood missed in one sentence", () => {
			const d = frameDetail(entry(arpRequest(1, 3), { flood: "group", to: ports([2]) }), machinesTo(4));
			expect(d.did[1]).toEqual(["Ports 3 and 4 were down, so ", only(3), " and ", only(4), " never saw it."]);
		});

		it("says a learned destination got the frame alone", () => {
			const d = frameDetail(entry(ping(1, 2), { to: ports([2]) }), holder);
			expect(d.did).toEqual([["switch0 had learned ", only(2), " on port 2, so it forwarded the frame there only."]]);
		});

		it("says a learned destination that leads nowhere live was not delivered", () => {
			const d = frameDetail(entry(ping(1, 2), { to: 0 }), holder);
			expect(d.did).toEqual([
				[
					"switch0 did not deliver it: the address it learned for ",
					only(2),
					" leads back to port 1 or to a port that is down.",
				],
			]);
		});
	});

	it("dumps the bytes 16 to a row, giving a machine's MAC and IP bytes that machine", () => {
		const d = frameDetail(entry(arpRequest(1, 3)), holder);
		expect(d.dump).toEqual([
			{
				offset: "0000",
				runs: [
					{ text: "ff ff ff ff ff ff", n: null },
					{ text: "52 54 00 88 00 0b", n: 1 },
					{ text: "08 06 00 01", n: null },
				],
			},
			{
				offset: "0010",
				runs: [
					{ text: "08 00 06 04 00 01", n: null },
					{ text: "52 54 00 88 00 0b", n: 1 },
					{ text: "0a 58 00 0b", n: 1 },
				],
			},
			{
				offset: "0020",
				runs: [
					{ text: "00 00 00 00 00 00", n: null },
					{ text: "0a 58 00 0d", n: 3 },
				],
			},
		]);
	});

	it("colours IPv4 addresses in the dump", () => {
		const d = frameDetail(entry(ping(1, 2)), holder);
		const coloured = d.dump.flatMap((row) => row.runs.filter((r) => r.n).map((r) => `node${r.n} ${r.text}`));
		expect(coloured).toEqual([
			"node2 52 54 00 88 00 0c",
			"node1 52 54 00 88 00 0b",
			"node1 0a 58 00 0b",
			"node2 0a 58",
			"node2 00 0c",
		]);
	});
});

describe("frameDetail of a frame in a VLAN", () => {
	const lan = parseSwitchName("lan") as SwitchName;
	const vlan10: LabNames = {
		holder: ({ port }) => (port <= 4 ? only(port) : null),
		carries: ({ port }, vlan) => (port <= 2 ? vlan === 10 : port === 8 || vlan === 20),
		severalNics: () => false,
		switchLabel: (on) => on,
	};

	it("says its VLAN in the summary, and has its 802.1Q tag where it had one", () => {
		const tagged = frameDetail(
			entry(arpRequest(1, 9), { switch: lan, to: ports([8]), vlan: 10, tagged: ports([8]) }),
			vlan10,
		);
		expect(tagged.summary).toBe("42 bytes · 1618.52 s · in on lan port 1 · vlan 10");
		expect(tagged.groups[1]).toEqual({
			title: "802.1Q",
			fields: [
				{ label: "vlan", value: "10", who: null },
				{ label: "tagged on", value: "lan port 8", who: null },
			],
		});
		const plain = frameDetail(entry(arpRequest(1, 9), { switch: lan, vlan: 20 }), vlan10);
		expect(plain.summary).toMatch(/ · vlan 20$/);
		expect(plain.groups.map((g) => g.title)).not.toContain("802.1Q");
		expect(frameDetail(entry(arpRequest(1, 3)), holder).groups.map((g) => g.title)).toEqual([
			"ethernet II",
			"arp request",
		]);
	});

	it("dumps the bytes as they were on the wire at the port it came in by, with the tag it had there", () => {
		const came = (tagged: readonly PortNo[]) =>
			frameDetail(
				entry(arpRequest(1, 3), { switch: lan, from: 8, to: ports([1]), vlan: 10, tagged: ports(tagged) }),
				vlan10,
			);
		const d = came([8]);
		expect(d.summary).toBe("46 bytes · 1618.52 s · in on lan port 8 · vlan 10");
		expect(d.dump).toEqual([
			{
				offset: "0000",
				runs: [
					{ text: "ff ff ff ff ff ff", n: null },
					{ text: "52 54 00 88 00 0b", n: 1 },
					{ text: "81 00 00 0a", n: null },
				],
			},
			{
				offset: "0010",
				runs: [
					{ text: "08 06 00 01 08 00 06 04 00 01", n: null },
					{ text: "52 54 00 88 00 0b", n: 1 },
				],
			},
			{
				offset: "0020",
				runs: [
					{ text: "0a 58 00 0b", n: 1 },
					{ text: "00 00 00 00 00 00", n: null },
					{ text: "0a 58 00 0d", n: 3 },
				],
			},
		]);
		const untagged = came([1]);
		expect(untagged.summary).toBe("42 bytes · 1618.52 s · in on lan port 8 · vlan 10");
		expect(untagged.dump[0].runs.at(-1)).toEqual({ text: "08 06 00 01", n: null });
	});

	it("says that the machines of other VLANs never saw a broadcast, apart from those whose port was down", () => {
		const d = frameDetail(
			entry(arpRequest(1, 9), { switch: lan, flood: "group", to: ports([8]), vlan: 10, tagged: ports([8]) }),
			vlan10,
		);
		expect(d.did.slice(1)).toEqual([
			["lan port 2 was down, so ", only(2), " never saw it."],
			["lan ports 3 and 4 are not in vlan 10, so ", only(3), " and ", only(4), " never saw it."],
		]);
	});
});

describe("frameDetail of a frame that a cable dropped", () => {
	it("says after what the switch did which cable dropped it and why, and who never saw it", () => {
		const d = frameDetail(entry(ping(1, 2), { to: ports([2]), dropped: [{ port: 2, reason: "loss" }] }), machinesTo(3));
		expect(d.did).toEqual([
			["switch0 had learned ", only(2), " on port 2, so it forwarded the frame there only."],
			["The cable out of port 2 lost it, so ", only(2), " never saw it."],
		]);
		const between = frameDetail(
			entry(ping(1, 2), { to: ports([8]), dropped: [{ port: 8, reason: "rate" }] }),
			machinesTo(3),
		);
		expect(between.did[1]).toEqual(["The cable out of port 8 had no room for it at its rate."]);
	});

	it("says of one that its cable dropped on the way from its machine that the switch never had it", () => {
		const d = frameDetail(entry(ping(1, 2), { dropped: [{ port: 1, reason: "mtu" }] }), machinesTo(3));
		expect(d.did).toEqual([
			["The cable into port 1 carries no frame that long, by its MTU, so switch0 never had the frame."],
		]);
	});
});
