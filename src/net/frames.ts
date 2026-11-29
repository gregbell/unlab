// Ethernet, ARP and IPv4 helpers, and the ICMP, UDP and TCP headers after
// IPv4's. Pure byte poking, no dependencies, so the same code runs on the main
// thread, in a Web Worker and in Node.

export const ETH_HDR = 14;
/** The longest frame Ethernet carries, without its checksum: 1,500 bytes after the header. A tag adds `TAG_BYTES`. */
export const ETH_MAX = ETH_HDR + 1500;
export const ETH_ARP = 0x0806;
export const ETH_IPV4 = 0x0800;
export const ETH_IPV6 = 0x86dd;

export const IP_ICMP = 1;
export const IP_TCP = 6;
export const IP_UDP = 17;

/** Dotted quad -> host-order u32. */
export function ip4(s: string): number {
	const p = s.split(".");
	if (p.length !== 4) throw new Error(`bad IPv4: ${s}`);
	let n = 0;
	for (const part of p) {
		const b = Number(part);
		if (!Number.isInteger(b) || b < 0 || b > 255) throw new Error(`bad IPv4: ${s}`);
		n = (n * 256 + b) >>> 0;
	}
	return n >>> 0;
}

/** Host-order u32 -> dotted quad. */
export function ip4str(n: number): string {
	return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

export function parseMac(s: string): Uint8Array {
	const parts = s.split(/[:-]/);
	if (parts.length !== 6) throw new Error(`bad MAC: ${s}`);
	return new Uint8Array(
		parts.map((p) => {
			const b = Number.parseInt(p, 16);
			if (!Number.isInteger(b) || b < 0 || b > 255) throw new Error(`bad MAC: ${s}`);
			return b;
		}),
	);
}

/**
 * The byte at `off`, or 0 past the end of the frame: what a shift or a mask
 * of the missing byte gave. Readers check a frame's length before they read.
 */
export const byte = (f: Uint8Array, off: number): number => f[off] ?? 0;

export function macStr(b: Uint8Array, off = 0): string {
	let s = "";
	for (let i = 0; i < 6; i++) {
		const octet = b[off + i];
		if (octet === undefined) throw new RangeError(`No MAC at ${off} of ${b.length} bytes.`);
		s += (i ? ":" : "") + octet.toString(16).padStart(2, "0");
	}
	return s;
}

export const dstMac = (f: Uint8Array): string => macStr(f, 0);
export const srcMac = (f: Uint8Array): string => macStr(f, 6);
export const BROADCAST_MAC = "ff:ff:ff:ff:ff:ff";
/** Who a frame to a group is for, where a machine's name would be. */
export const EVERYONE = "everyone";

export function ethertype(f: Uint8Array): number {
	return f.length < ETH_HDR ? -1 : (byte(f, 12) << 8) | byte(f, 13);
}

/** The 802.1Q tag: its type where the frame's own type would be, then the VLAN ID in the low 12 bits of the next two bytes. */
export const ETH_VLAN = 0x8100;
export const TAG_BYTES = 4;
/** A tag of VLAN 0 gives only a priority, so the frame is in the VLAN it would be in with no tag. */
export const PRIORITY_ONLY = 0;
/** No frame is in VLAN 4095. */
export const RESERVED_VLAN = 4095;

/** The VLAN ID in the frame's 802.1Q tag, or null for a frame that has none. */
export function vlanTag(f: Uint8Array): number | null {
	if (f.length < ETH_HDR + TAG_BYTES || f[12] !== ETH_VLAN >> 8 || f[13] !== (ETH_VLAN & 255)) return null;
	return ((byte(f, 14) & 15) << 8) | byte(f, 15);
}

/** The frame with an 802.1Q tag for the VLAN after its addresses. */
export function withTag(f: Uint8Array, vlan: number): Uint8Array {
	const out = new Uint8Array(f.length + TAG_BYTES);
	out.set(f.subarray(0, 12));
	out[12] = ETH_VLAN >> 8;
	out[13] = ETH_VLAN & 255;
	out[14] = (vlan >> 8) & 15;
	out[15] = vlan & 255;
	out.set(f.subarray(12), 12 + TAG_BYTES);
	return out;
}

/**
 * A frame as it was on the wire at a port: with a tag for its VLAN when
 * `tagged`, a mask with bit p-1 for port p, says it had one there.
 */
export function onWire(f: Uint8Array, vlan: number, tagged: number, port: number): Uint8Array {
	return tagged & (1 << (port - 1)) ? withTag(f, vlan) : f;
}

/** The frame without the 802.1Q tag that `vlanTag` found. */
export function withoutTag(f: Uint8Array): Uint8Array {
	const out = new Uint8Array(f.length - TAG_BYTES);
	out.set(f.subarray(0, 12));
	out.set(f.subarray(12 + TAG_BYTES), 12);
	return out;
}

/** Broadcast, or any multicast (low bit of the first octet). */
export function isGroupMac(f: Uint8Array): boolean {
	return (byte(f, 0) & 1) === 1;
}

/** Why a switch flooded a frame: a broadcast or multicast address, or a unicast address it has not learned. */
export type Flood = "group" | "unknown";

export const u16 = (f: Uint8Array, off: number): number => (byte(f, off) << 8) | byte(f, off + 1);
export const u32 = (f: Uint8Array, off: number): number =>
	((byte(f, off) << 24) | (byte(f, off + 1) << 16) | (byte(f, off + 2) << 8) | byte(f, off + 3)) >>> 0;

/** Whether the six bytes at `off` are `mac`. */
export function macEquals(f: Uint8Array, off: number, mac: Uint8Array): boolean {
	for (let i = 0; i < 6; i++) if (f[off + i] !== mac[i]) return false;
	return true;
}

/** Where each address starts in a frame, by the protocol that puts it there. */
export const ETH_DST = 0;
export const ETH_SRC = 6;
export const ARP_SENDER_MAC = ETH_HDR + 8;
export const ARP_SENDER_IP = ETH_HDR + 14;
export const ARP_TARGET_MAC = ETH_HDR + 18;
export const ARP_TARGET_IP = ETH_HDR + 24;
export const IPV4_SRC = ETH_HDR + 12;
export const IPV4_DST = ETH_HDR + 16;

/** An ARP frame with all of its message. */
export const isArp = (f: Uint8Array): boolean => ethertype(f) === ETH_ARP && f.length >= ETH_HDR + 28;

/** An IPv4 frame with all of its fixed header. */
export const isIpv4 = (f: Uint8Array): boolean =>
	ethertype(f) === ETH_IPV4 && f.length >= ETH_HDR + 20 && byte(f, ETH_HDR) >> 4 === 4;

/** The protocol an IPv4 frame carries, or -1 for any other frame. */
export const ipProto = (f: Uint8Array): number => (isIpv4(f) ? byte(f, ETH_HDR + 9) : -1);

/** The bytes in an IPv4 frame's header, its options included. */
export const ipHeaderLength = (f: Uint8Array): number => (byte(f, ETH_HDR) & 15) * 4;

/** ARP sender/target protocol addresses, or null if this is not an ARP frame. */
export function arpAddrs(f: Uint8Array): { op: number; spa: number; tpa: number } | null {
	if (!isArp(f)) return null;
	return { op: u16(f, ETH_HDR + 6), spa: u32(f, ARP_SENDER_IP), tpa: u32(f, ARP_TARGET_IP) };
}

/** IPv4 source/destination/protocol, or null if this is not an IPv4 frame. */
export function ipAddrs(f: Uint8Array): { proto: number; src: number; dst: number; ihl: number; ttl: number } | null {
	if (!isIpv4(f)) return null;
	return {
		proto: byte(f, ETH_HDR + 9),
		src: u32(f, IPV4_SRC),
		dst: u32(f, IPV4_DST),
		ihl: ipHeaderLength(f),
		ttl: byte(f, ETH_HDR + 8),
	};
}

/** L4 ports for TCP/UDP, after the IPv4 header. */
export function l4Ports(f: Uint8Array, ip: { proto: number; ihl: number }): { sport: number; dport: number } | null {
	if (ip.proto !== IP_TCP && ip.proto !== IP_UDP) return null;
	const o = ETH_HDR + ip.ihl;
	if (f.length < o + 4) return null;
	return { sport: u16(f, o), dport: u16(f, o + 2) };
}

export type Transport =
	| {
			readonly proto: typeof IP_ICMP;
			readonly type: number;
			readonly code: number;
			readonly id: number;
			readonly seq: number;
	  }
	| { readonly proto: typeof IP_UDP; readonly sport: number; readonly dport: number; readonly length: number }
	| {
			readonly proto: typeof IP_TCP;
			readonly sport: number;
			readonly dport: number;
			readonly flags: number;
			readonly seq: number;
	  };

/** The ICMP, UDP or TCP header after the IPv4 one, or null for another protocol or a header cut short. */
export function transport(f: Uint8Array, ip: { proto: number; ihl: number }): Transport | null {
	const o = ETH_HDR + ip.ihl;
	if (ip.proto === IP_ICMP && f.length >= o + 8) {
		return { proto: IP_ICMP, type: byte(f, o), code: byte(f, o + 1), id: u16(f, o + 4), seq: u16(f, o + 6) };
	}
	if (ip.proto === IP_UDP && f.length >= o + 8) {
		return { proto: IP_UDP, sport: u16(f, o), dport: u16(f, o + 2), length: u16(f, o + 4) };
	}
	if (ip.proto === IP_TCP && f.length >= o + 14) {
		return { proto: IP_TCP, sport: u16(f, o), dport: u16(f, o + 2), flags: byte(f, o + 13), seq: u32(f, o + 4) };
	}
	return null;
}

export type AddressSpan =
	| { readonly kind: "mac"; readonly start: number; readonly end: number }
	| { readonly kind: "ip"; readonly start: number; readonly end: number; readonly ip: number };

/** The bytes of each MAC and IPv4 address in the frame: Ethernet's two MACs, then ARP's MACs and addresses or IPv4's addresses. */
export function addressSpans(f: Uint8Array): AddressSpan[] {
	const mac = (start: number): AddressSpan => ({ kind: "mac", start, end: start + 6 });
	const ip = (start: number): AddressSpan => ({ kind: "ip", start, end: start + 4, ip: u32(f, start) });
	const spans = [ETH_DST, ETH_SRC].filter((at) => f.length >= at + 6).map(mac);
	if (isArp(f)) spans.push(mac(ARP_SENDER_MAC), ip(ARP_SENDER_IP), mac(ARP_TARGET_MAC), ip(ARP_TARGET_IP));
	else if (isIpv4(f)) spans.push(ip(IPV4_SRC), ip(IPV4_DST));
	return spans;
}

/** To a DHCP server, whichever one is listening. */
export function isDhcpRequest(f: Uint8Array): boolean {
	const ip = ipAddrs(f);
	return ip?.proto === IP_UDP && l4Ports(f, ip)?.dport === 67;
}
