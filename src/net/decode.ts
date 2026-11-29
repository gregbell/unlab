// Decode a frame into one tcpdump-ish line for the inspector.

import { bpduText, decodeBpdu } from "./bpdu.ts";
import {
	arpAddrs,
	byte,
	dstMac,
	ETH_ARP,
	ETH_HDR,
	ETH_IPV4,
	ETH_IPV6,
	ethertype,
	IP_ICMP,
	IP_TCP,
	IP_UDP,
	ip4str,
	ipAddrs,
	l4Ports,
	srcMac,
	u16,
} from "./frames.ts";

export interface Decoded {
	/** A short protocol label for colouring, e.g. "ARP", "ICMP", "TCP". */
	proto: string;
	src: string;
	dst: string;
	info: string;
}

/** The names of the ethertypes, IP protocols and ICMP types that the lab has a name for. */
export const ETHERTYPES: Readonly<Record<number, string>> = {
	[ETH_ARP]: "ARP",
	[ETH_IPV4]: "IPv4",
	[ETH_IPV6]: "IPv6",
};
export const IP_PROTOCOLS: Readonly<Record<number, string>> = { [IP_ICMP]: "ICMP", [IP_TCP]: "TCP", [IP_UDP]: "UDP" };
export const ICMP_TYPES: Readonly<Record<number, string>> = {
	0: "echo reply",
	3: "destination unreachable",
	5: "redirect",
	8: "echo request",
	11: "time exceeded",
};

const TCP_FLAGS: readonly (readonly [number, string])[] = [
	[0x02, "S"],
	[0x10, "."],
	[0x08, "P"],
	[0x01, "F"],
	[0x04, "R"],
	[0x20, "U"],
];

/** TCP's flags as tcpdump writes them, `S.` for SYN and ACK, or `.` for none. */
export function tcpFlagText(bits: number): string {
	return (
		TCP_FLAGS.filter(([bit]) => bits & bit)
			.map(([, letter]) => letter)
			.join("") || "."
	);
}

export function decode(frame: Uint8Array): Decoded {
	const et = ethertype(frame);
	const src = srcMac(frame);
	const dst = dstMac(frame);

	const arp = arpAddrs(frame);
	if (arp) {
		const who =
			arp.op === 1
				? `who has ${ip4str(arp.tpa)}? tell ${ip4str(arp.spa)}`
				: arp.op === 2
					? `${ip4str(arp.spa)} is at ${src}`
					: `opcode ${arp.op}`;
		return { proto: "ARP", src, dst, info: who };
	}

	const ip = ipAddrs(frame);
	if (ip) {
		const s = ip4str(ip.src);
		const d = ip4str(ip.dst);
		const l4 = l4Ports(frame, ip);
		const payload = frame.length - ETH_HDR - ip.ihl;
		if (ip.proto === IP_ICMP) {
			const o = ETH_HDR + ip.ihl;
			const type = frame[o];
			const seq = frame.length >= o + 8 ? u16(frame, o + 6) : 0;
			return {
				proto: "ICMP",
				src: s,
				dst: d,
				info: `${(type === undefined ? undefined : ICMP_TYPES[type]) ?? `type ${type}`} seq ${seq}, ${payload} bytes`,
			};
		}
		if (ip.proto === IP_TCP && l4) {
			const o = ETH_HDR + ip.ihl;
			const dataOff = frame.length >= o + 13 ? (byte(frame, o + 12) >> 4) * 4 : 20;
			return {
				proto: "TCP",
				src: `${s}:${l4.sport}`,
				dst: `${d}:${l4.dport}`,
				info: `[${frame.length < o + 14 ? "" : tcpFlagText(byte(frame, o + 13))}] ${Math.max(0, payload - dataOff)} bytes`,
			};
		}
		if (ip.proto === IP_UDP && l4) {
			const what = l4.dport === 67 || l4.sport === 68 ? " (DHCP)" : l4.dport === 53 || l4.sport === 53 ? " (DNS)" : "";
			return {
				proto: "UDP",
				src: `${s}:${l4.sport}`,
				dst: `${d}:${l4.dport}`,
				info: `${Math.max(0, payload - 8)} bytes${what}`,
			};
		}
		return { proto: `IP/${ip.proto}`, src: s, dst: d, info: `${payload} bytes` };
	}

	const bpdu = decodeBpdu(frame);
	if (bpdu) return { proto: bpdu.rapid ? "RSTP" : "STP", src, dst, info: bpduText(bpdu) };

	const label =
		et === ETH_IPV6
			? "IPv6"
			: et === ETH_ARP || et === ETH_IPV4
				? "truncated"
				: `0x${Math.max(et, 0).toString(16).padStart(4, "0")}`;
	return { proto: label, src, dst, info: `${frame.length} bytes` };
}
