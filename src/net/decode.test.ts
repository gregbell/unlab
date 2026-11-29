import { describe, expect, it } from "vitest";
import { arpRequest, eth, ip, ipv4Packet, mac, ping, tcpSegment, udpSegment } from "../../test/support/frames.ts";
import { decode } from "./decode.ts";

const ipv4 = (proto: number, l4: number[]) => eth(mac(2), mac(1), 0x0800, ipv4Packet(ip(1), ip(2), proto, l4));

describe("decode", () => {
	it("says who an ARP request asks for", () => {
		expect(decode(arpRequest(1, 3))).toEqual({
			proto: "ARP",
			src: "52:54:00:88:00:0b",
			dst: "ff:ff:ff:ff:ff:ff",
			info: "who has 10.88.0.13? tell 10.88.0.11",
		});
	});

	it("names an ICMP type it knows, and gives the number of one it does not", () => {
		expect(decode(ping(1, 2, 5)).info).toBe("echo request seq 5, 64 bytes");
		expect(decode(ipv4(1, [42, 0, 0, 0, 0, 0, 0, 9])).info).toBe("type 42 seq 9, 8 bytes");
	});

	it("gives TCP's ports, its flags and the bytes after its header", () => {
		expect(decode(ipv4(6, [...tcpSegment(40000, 22, 0x3f), 1, 2, 3]))).toEqual({
			proto: "TCP",
			src: "10.88.0.11:40000",
			dst: "10.88.0.12:22",
			info: "[S.PFRU] 3 bytes",
		});
		expect(decode(ipv4(6, tcpSegment(40000, 22, 0))).info).toBe("[.] 0 bytes");
		expect(decode(ipv4(6, tcpSegment(40000, 22)).subarray(0, 46)).info).toBe("[] 0 bytes");
	});

	it("marks DHCP and DNS among UDP", () => {
		expect(decode(ipv4(17, udpSegment(68, 67, 4))).info).toBe("4 bytes (DHCP)");
		expect(decode(ipv4(17, udpSegment(40000, 53))).info).toBe("0 bytes (DNS)");
		expect(decode(ipv4(17, udpSegment(5000, 6000))).info).toBe("0 bytes");
	});

	it("labels a frame cut short in its ARP or IPv4 header, and any other by its type", () => {
		expect(decode(arpRequest(1, 3).subarray(0, 41))).toMatchObject({ proto: "truncated", info: "41 bytes" });
		expect(decode(eth(mac(1), mac(2), 0x88cc, [1, 2]))).toMatchObject({ proto: "0x88cc", info: "16 bytes" });
		expect(decode(ipv4(47, [0, 0, 8, 0]))).toMatchObject({ proto: "IP/47", info: "4 bytes" });
	});
});
