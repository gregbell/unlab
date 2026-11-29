// What the frame detail panel shows for one captured frame, as plain data:
// decoded groups, the switch's decision in words, and the hex dump with the
// bytes that name a machine marked by machine.

import type { FrameEntry, RowNames } from "../../capture/index.ts";
import { type DropReason, PORTS, type PortNo, type PortRef, portText } from "../../model/index.ts";
import {
	ARP_SENDER_MAC,
	ARP_TARGET_MAC,
	addressSpans,
	arpAddrs,
	type Bpdu,
	BROADCAST_MAC,
	bpduState,
	bridgeText,
	decodeBpdu,
	dstMac,
	ETH_DST,
	ETH_SRC,
	ETHERTYPES,
	ethertype,
	ICMP_TYPES,
	IP_ICMP,
	IP_PROTOCOLS,
	IP_TCP,
	IP_UDP,
	ip4str,
	ipAddrs,
	isForBridges,
	isGroupMac,
	macStr,
	nameOf,
	nicLabel,
	nicOfMac,
	onWire,
	srcMac,
	tcpFlagText,
	transport,
} from "../../net/index.ts";

/** Machine n, and how to write it: its name, or `node2:eth1` where the name alone does not say which NIC. */
export interface Named {
	readonly n: number;
	readonly label: string;
}

export type Who = ({ readonly kind: "machine" } & Named) | { readonly kind: "everyone" } | null;

export interface DetailField {
	readonly label: string;
	readonly value: string;
	/** Who the value names, shown after it. */
	readonly who: Who;
}

export interface DetailGroup {
	readonly title: string;
	readonly fields: readonly DetailField[];
}

/** A sentence whose machine names are painted in their hues. */
export type Words = readonly (string | Named)[];

export interface DumpRun {
	/** Space-separated hex bytes. */
	readonly text: string;
	/** Whose the bytes are. */
	readonly n: number | null;
}

export interface DumpRow {
	readonly offset: string;
	readonly runs: readonly DumpRun[];
}

export interface FrameDetail {
	/** `frame 189`. */
	readonly title: string;
	/** `42 bytes · 1618.52 s · in on port 1`. */
	readonly summary: string;
	/** `ethernet II`, then the protocols it carries. */
	readonly groups: readonly DetailGroup[];
	/** One or two sentences on what the switch did with it. */
	readonly did: readonly Words[];
	readonly dump: readonly DumpRow[];
}

/** The lab as it is now, for naming what a frame's bytes point at. */
export interface LabNames extends RowNames {
	/** Which machine holds a port, if any. */
	holder(port: PortRef): Named | null;
	/** Whether the port carries the VLAN now. */
	carries(port: PortRef, vlan: number): boolean;
}

const hex = (n: number, width: number): string => n.toString(16).padStart(width, "0");

const field = (label: string, value: string | number, who: Who = null): DetailField => ({
	label,
	value: String(value),
	who,
});
const named = (n: number, { names }: FrameEntry): Named => ({ n, label: nameOf(names, n) });

/** Which machine had the address when the frame was captured. */
function ipWho(ip: number, e: FrameEntry): Who {
	const at = e.names.addresses.get(ip);
	return at ? { kind: "machine", ...named(at.n, e) } : null;
}

function macNamed(e: FrameEntry, off: number, names: LabNames): Named | null {
	const at = nicOfMac(e.bytes, off);
	if (!at) return null;
	const name = nameOf(e.names, at.n);
	return { n: at.n, label: nicLabel(name, at.nic, names.severalNics(name)) };
}

function macWho(e: FrameEntry, off: number, names: LabNames): Who {
	if (macStr(e.bytes, off) === BROADCAST_MAC) return { kind: "everyone" };
	const at = macNamed(e, off, names);
	return at && { kind: "machine", ...at };
}

/** `f` is the frame as it was on the wire: with a tag after its addresses, it is longer than `e.bytes` by the tag. */
function dump(e: FrameEntry, f: Uint8Array): DumpRow[] {
	const tag = f.length - e.bytes.length;
	const owner: (number | null)[] = new Array(f.length).fill(null);
	const starts = new Set<number>();
	for (const span of addressSpans(e.bytes)) {
		const n = span.kind === "mac" ? nicOfMac(e.bytes, span.start)?.n : e.names.addresses.get(span.ip)?.n;
		if (n === undefined) continue;
		const start = span.start < 12 ? span.start : span.start + tag;
		owner.fill(n, start, start + span.end - span.start);
		starts.add(start);
	}
	const rows: DumpRow[] = [];
	for (let row = 0; row < f.length; row += 16) {
		const runs: { text: string; n: number | null }[] = [];
		for (let i = row; i < Math.min(row + 16, f.length); i++) {
			const last = runs[runs.length - 1];
			if (last && last.n === owner[i] && !starts.has(i)) last.text += ` ${hex(f[i], 2)}`;
			else runs.push({ text: hex(f[i], 2), n: owner[i] });
		}
		rows.push({ offset: hex(row, 4), runs });
	}
	return rows;
}

/** What a bridge said, as 802.1D-2004 clause 9 lays it out. */
function bpduGroup(bpdu: Bpdu): DetailGroup {
	const flags = [
		...(bpdu.proposal ? ["proposal"] : []),
		...(bpdu.agreement ? ["agreement"] : []),
		...(bpdu.topologyChange ? ["topology change"] : []),
	];
	return {
		title: bpdu.rapid ? "rapid spanning tree" : "spanning tree",
		fields: [
			field("root", bridgeText(bpdu.root)),
			field("cost", bpdu.cost),
			field("bridge", bridgeText(bpdu.bridge)),
			field("port", bpdu.port & 0x0fff),
			field("role", bpdu.role),
			...(bpdu.rapid ? [field("state", bpduState(bpdu))] : []),
			...(flags.length === 0 ? [] : [field("flags", flags.join(", "))]),
			field("message age", `${bpdu.age} s`),
		],
	};
}

function groups(e: FrameEntry, names: LabNames): DetailGroup[] {
	const f = e.bytes;
	const type = ethertype(f);
	// A bridge's message is an 802.3 frame, where the type would be its length.
	const bpdu = decodeBpdu(f);
	const out: DetailGroup[] = [
		{
			title: "ethernet II",
			fields: [
				field("destination", dstMac(f), isGroupMac(f) ? { kind: "everyone" } : macWho(e, ETH_DST, names)),
				field("source", srcMac(f), macWho(e, ETH_SRC, names)),
				bpdu
					? field("length", type)
					: field("type", `0x${hex(Math.max(type, 0), 4)}${ETHERTYPES[type] ? ` ${ETHERTYPES[type]}` : ""}`),
			],
		},
	];
	if (bpdu) return [...out, bpduGroup(bpdu)];

	if (e.tagged !== 0) {
		const on = PORTS.filter((p) => e.tagged & (1 << (p - 1))).map((p) => portWord(e, p, names));
		out.push({
			title: "802.1Q",
			fields: [
				field("vlan", e.vlan),
				field("tagged on", on.length === 1 ? on[0] : `${on.slice(0, -1).join(", ")} and ${on.at(-1)}`),
			],
		});
	}

	const arp = arpAddrs(f);
	if (arp) {
		out.push({
			title: arp.op === 1 ? "arp request" : arp.op === 2 ? "arp reply" : `arp opcode ${arp.op}`,
			fields: [
				field("sender mac", macStr(f, ARP_SENDER_MAC), macWho(e, ARP_SENDER_MAC, names)),
				field("sender ip", ip4str(arp.spa), ipWho(arp.spa, e)),
				field("target mac", macStr(f, ARP_TARGET_MAC), macWho(e, ARP_TARGET_MAC, names)),
				field("target ip", ip4str(arp.tpa), ipWho(arp.tpa, e)),
			],
		});
		return out;
	}

	const ip = ipAddrs(f);
	if (!ip) return out;
	out.push({
		title: "ipv4",
		fields: [
			field("source", ip4str(ip.src), ipWho(ip.src, e)),
			field("destination", ip4str(ip.dst), ipWho(ip.dst, e)),
			field("ttl", ip.ttl),
			field("protocol", `${ip.proto}${IP_PROTOCOLS[ip.proto] ? ` ${IP_PROTOCOLS[ip.proto]}` : ""}`),
		],
	});
	const l4 = transport(f, ip);
	if (l4?.proto === IP_ICMP) {
		const kind = ICMP_TYPES[l4.type];
		out.push({
			title: kind ? `icmp ${kind}` : "icmp",
			fields: [field("type", l4.type), field("code", l4.code), field("id", l4.id), field("seq", l4.seq)],
		});
	} else if (l4?.proto === IP_UDP) {
		out.push({
			title: "udp",
			fields: [field("source port", l4.sport), field("destination port", l4.dport), field("length", l4.length)],
		});
	} else if (l4?.proto === IP_TCP) {
		out.push({
			title: "tcp",
			fields: [
				field("source port", l4.sport),
				field("destination port", l4.dport),
				field("flags", `[${tcpFlagText(l4.flags)}]`),
				field("seq", l4.seq),
			],
		});
	}
	return out;
}

/** `a`, `a and b`, `a, b and c`, each item already a run of words. */
function list(items: readonly Words[]): Words {
	return items.flatMap((item, i) => [i === 0 ? "" : i === items.length - 1 ? " and " : ", ", ...item]);
}

/** Joins adjacent strings, so a sentence compares and renders as few pieces as it has. */
function sentence(...parts: Words): Words {
	const out: (string | Named)[] = [];
	for (const part of parts) {
		const last = out[out.length - 1];
		if (typeof part === "string" && typeof last === "string") out[out.length - 1] = last + part;
		else if (part !== "") out.push(part);
	}
	return out;
}

/** `port 3`, or `lan port 3` in a lab with several switches. */
const portWord = (e: FrameEntry, port: PortNo, names: LabNames): string => portText(names.switchLabel(e.switch), port);

const atPort = (e: FrameEntry, port: PortNo, names: LabNames): Words => {
	const holder = names.holder({ switch: e.switch, port });
	return holder ? [holder, ` on ${portWord(e, port, names)}`] : [portWord(e, port, names)];
};

/** The destination by name if the lab can name it, else its raw MAC. */
function destination(e: FrameEntry, names: LabNames): Words {
	const f = e.bytes;
	const ip = ipAddrs(f);
	const byIp = ip ? e.names.addresses.get(ip.dst) : undefined;
	return [macNamed(e, ETH_DST, names) ?? (byIp ? named(byIp.n, e) : dstMac(f))];
}

const DROPPED: Readonly<Record<DropReason, string>> = {
	loss: "lost it",
	rate: "had no room for it at its rate",
	mtu: "carries no frame that long, by its MTU",
};

/** A sentence for each cable that dropped it, after what the switch did. */
function dropped(e: FrameEntry, names: LabNames): Words[] {
	return e.dropped.map(({ port, reason }) => {
		const holder = names.holder({ switch: e.switch, port });
		return sentence(
			`The cable out of ${portWord(e, port, names)} ${DROPPED[reason]}`,
			...(holder ? [", so ", holder, " never saw it."] : ["."]),
		);
	});
}

function did(e: FrameEntry, names: LabNames): Words[] {
	const lost = e.dropped.find(({ port }) => port === e.from);
	if (lost) {
		const cable = `The cable into ${portWord(e, e.from, names)} ${DROPPED[lost.reason]}`;
		return [sentence(`${cable}, so ${e.switch} never had the frame.`)];
	}
	if (isForBridges(e.bytes)) {
		return [sentence(`${e.switch}'s spanning tree read it. A switch sends no bridge's message on.`)];
	}
	return [...switched(e, names), ...dropped(e, names)];
}

function switched(e: FrameEntry, names: LabNames): Words[] {
	const delivered = PORTS.filter((p) => e.to & (1 << (p - 1)));
	const reached = list(delivered.map((p) => atPort(e, p, names)));
	const f = e.bytes;

	if (e.flood === null) {
		const [only] = delivered;
		if (only === undefined) {
			return [
				sentence(
					`${e.switch} did not deliver it: the address it learned for `,
					...destination(e, names),
					` leads back to ${portWord(e, e.from, names)} or to a port that is down.`,
				),
			];
		}
		return [
			sentence(
				`${e.switch} had learned `,
				...destination(e, names),
				` on ${portWord(e, only, names)}, so it forwarded the frame there only.`,
			),
		];
	}

	const first =
		e.flood === "group"
			? sentence(
					`${dstMac(f) === BROADCAST_MAC ? "Broadcast" : "Multicast"}, so sent out every live port`,
					...(delivered.length ? [": delivered to ", ...reached, "."] : [", but no other port was up."]),
				)
			: sentence(
					`${e.switch} did not know where `,
					...destination(e, names),
					" is, so it flooded the frame",
					...(delivered.length ? [": delivered to ", ...reached, "."] : [", but no other port was up."]),
				);

	const others = PORTS.filter((p) => p !== e.from && !delivered.includes(p)).flatMap((p) => {
		const holder = names.holder({ switch: e.switch, port: p });
		return holder ? [{ port: p, holder, apart: !names.carries({ switch: e.switch, port: p }, e.vlan) }] : [];
	});
	const label = names.switchLabel(e.switch);
	const on = label === null ? "Port" : `${label} port`;
	const why = (missed: typeof others, was: string, were: string): Words[] => {
		if (missed.length === 0) return [];
		return [
			sentence(
				missed.length === 1 ? `${on} ` : `${on}s `,
				...list(missed.map((m) => [String(m.port)])),
				missed.length === 1 ? was : were,
				...list(missed.map((m) => [m.holder])),
				" never saw it.",
			),
		];
	};
	return [
		first,
		...why(
			others.filter((m) => !m.apart),
			" was down, so ",
			" were down, so ",
		),
		...why(
			others.filter((m) => m.apart),
			` is not in vlan ${e.vlan}, so `,
			` are not in vlan ${e.vlan}, so `,
		),
	];
}

export function frameDetail(e: FrameEntry, names: LabNames): FrameDetail {
	// As it came in, as the summary says, so the bytes have the tag that it had there.
	const wire = onWire(e.bytes, e.vlan, e.tagged, e.from);
	return {
		title: `frame ${e.seq}`,
		summary: [
			`${wire.length} bytes`,
			`${(e.t / 1000).toFixed(2)} s`,
			`in on ${portWord(e, e.from, names)}`,
			...(e.vlan !== 1 || e.tagged !== 0 ? [`vlan ${e.vlan}`] : []),
		].join(" · "),
		groups: groups(e, names),
		did: did(e, names),
		dump: dump(e, wire),
	};
}
