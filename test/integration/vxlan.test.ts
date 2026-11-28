// A VXLAN link between two guests on one lab switch, which makes one segment of a bridge on each, on real kernels.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { decode } from "../../src/net/index.ts";
import { bootLab, type TestLab } from "./lab.ts";

const VNI = 42;
const PORT = 4789;
/** Ethernet, IPv4 with no options, UDP and VXLAN headers: where the frame inside begins. */
const INNER = 14 + 20 + 8 + 8;

describe("VXLAN between two guests", () => {
	let lab: TestLab;
	beforeAll(async () => {
		lab = await bootLab([
			{ n: 1, ports: [1], distro: "lab" },
			{ n: 2, ports: [2], distro: "lab" },
		]);
		const [a, b] = lab.machines;
		// node1 is 10.88.0.11 and node2 10.88.0.12. Behind each, a namespace on the bridge, as 10.0.0.1 and 10.0.0.2.
		await Promise.all(
			[a, b].map((machine, i) =>
				machine.run(`set -e
ip link add vxlan0 type vxlan id ${VNI} local 10.88.0.1${i + 1} remote 10.88.0.1${2 - i} dstport ${PORT} dev eth0
ip link add br0 type bridge
ip link set vxlan0 master br0 up
ip link set br0 up
ip netns add ns
ip link add veth0 type veth peer name eth0 netns ns
ip link set veth0 master br0 up
ip -n ns addr add 10.0.0.${i + 1}/24 dev eth0
ip -n ns link set eth0 mtu 1450 up`),
			),
		);
	});
	afterAll(() => lab?.stop());

	test("the namespaces behind the bridges ping, with frames as large as the link carries", async () => {
		const [a] = lab.machines;
		expect(await a.run("cat /sys/class/net/vxlan0/mtu")).toBe("1450\n");
		expect(await a.run("ip netns exec ns ping -c 2 -W 2 10.0.0.2")).toContain("2 packets received");
		// 1422 bytes of data and 28 of headers fill the link's 1450, which is 1500 on the cable, and the switch takes them whole.
		lab.frames.length = 0;
		expect(await a.run("ip netns exec ns ping -c 2 -W 2 -s 1422 10.0.0.2")).toContain("2 packets received");
		const ip = lab.frames.filter((e) => e.from === 1 && decode(e.frame).proto === "UDP");
		expect(Math.max(...ip.map((e) => e.frame.length))).toBe(14 + 1500);
		const fragmented = ip.filter((e) => ((e.frame[20] << 8) | e.frame[21]) & 0x3fff);
		expect(fragmented).toEqual([]);
	});

	test("the cables between them carry only UDP between the two guests' addresses", async () => {
		const [a] = lab.machines;
		// The guests know each other's MAC first, so nothing but the pings is on the cables.
		await a.run("ping -c 1 -W 2 10.88.0.12");
		lab.frames.length = 0;
		expect(await a.run("ip netns exec ns ping -c 3 -W 2 10.0.0.2")).toContain("3 packets received");

		const seen = lab.frames.filter((e) => e.from === 1 || e.from === 2);
		expect(new Set(seen.map((e) => decode(e.frame).proto))).toEqual(new Set(["UDP"]));
		const ends = new Set(
			seen.map((e) => `${e.from} ${decode(e.frame).src} > ${decode(e.frame).dst}`.replace(/:\d+ >/, " >")),
		);
		expect(ends).toEqual(new Set([`1 10.88.0.11 > 10.88.0.12:${PORT}`, `2 10.88.0.12 > 10.88.0.11:${PORT}`]));
		expect(seen.every((e) => (e.frame[INNER - 4] << 16) + (e.frame[INNER - 3] << 8) + e.frame[INNER - 2] === VNI)).toBe(
			true,
		);
		const inside = seen.map((e) => decode(e.frame.subarray(INNER)));
		expect(inside.filter((d) => d.proto === "ICMP").map(({ src, dst }) => `${src} > ${dst}`)).toEqual(
			expect.arrayContaining(["10.0.0.1 > 10.0.0.2", "10.0.0.2 > 10.0.0.1"]),
		);
	});
});
