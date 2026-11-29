import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { conditions, seeded, seededStreams } from "../../test/support/conditions.ts";
import { arpRequest, ping } from "../../test/support/frames.ts";
import type { ConditionValues, PortNo, VlanId } from "../model/index.ts";
import { withTag } from "../net/index.ts";
import { Fabric } from "./fabric.ts";

/** Three switches in a ring, two machines on each, and a seeded run of frames, cuts, conditions and drains. */
function replay(seed: number, steps = 600): { lines: number; digest: string } {
	const rng = seeded(seed);
	const pick = <T>(of: readonly T[]): T => of[Math.floor(rng() * of.length)];
	const trace: string[] = [];
	const log = (line: string) => trace.push(line);
	const hex = (f: Uint8Array) => Buffer.from(f).toString("hex");
	const fabric = new Fabric(
		{
			tap: (slot, e) =>
				log(
					`tap ${slot} ${e.from}>${e.to} ${e.flood} ${e.looped} v${e.vlan} t${e.tagged} ${JSON.stringify(e.dropped)} ${hex(e.frame)}`,
				),
			storm: (slot, r, over) => log(`storm ${slot} ${over} ${JSON.stringify(r)}`),
			tree: (slot, t) => log(`tree ${slot} ${JSON.stringify(t)}`),
		},
		{ random: seededStreams(seed), macAgeMs: 30_000 },
	);
	let now = 1000;
	const slots = [fabric.addSwitch(), fabric.addSwitch(), fabric.addSwitch()];
	const machines = slots.flatMap((slot, i) =>
		([1, 2] as PortNo[]).map((port, j) => ({ n: i * 2 + j + 1, slot, port, plugged: true })),
	);
	const plug = (m: (typeof machines)[number]) =>
		fabric.attach(m.slot, m.port, { deliver: (f) => log(`at ${now} m${m.n} ${hex(f)}`) });
	for (const m of machines) plug(m);
	const ring = [
		[
			{ slot: slots[0], port: 7 as PortNo },
			{ slot: slots[1], port: 7 as PortNo },
		],
		[
			{ slot: slots[1], port: 8 as PortNo },
			{ slot: slots[2], port: 8 as PortNo },
		],
		[
			{ slot: slots[2], port: 7 as PortNo },
			{ slot: slots[0], port: 8 as PortNo },
		],
	] as const;
	for (const [a, b] of ring) fabric.cable(a, b);
	const stp = seed % 2 === 0;
	if (stp) for (const slot of slots) fabric.setTree(slot, { address: 0x5254_0000_0000 + slot });

	const wears: readonly ConditionValues[] = [
		{},
		{ delay: 20 },
		{ delay: 50, reorder: 40 },
		{ loss: 30 },
		{ rate: 64_000 },
		{ rate: 8_000, delay: 30 },
		{ rate: 200_000, delay: 10, reorder: 25 },
		{ mtu: 80 },
		{ delay: 5, loss: 10, reorder: 60, rate: 1_000_000 },
	];
	const ports = [...machines.map(({ slot, port }) => ({ slot, port })), ...ring.flat()];
	const frameFrom = (m: (typeof machines)[number]): Uint8Array => {
		const to = pick(machines).n;
		const kind = rng();
		if (kind < 0.3) return arpRequest(m.n, to);
		if (kind < 0.9) return ping(m.n, to, Math.floor(rng() * 1000));
		return withTag(ping(m.n, to), 10);
	};

	for (let step = 0; step < steps; step++) {
		now += pick([0, 0, 0.5, 1, 1, 3, 10, 40, 200, 2500]);
		const action = rng();
		if (action < 0.45) {
			const m = pick(machines);
			const burst = rng() < 0.05 ? 700 : 1 + Math.floor(rng() * 4);
			for (let i = 0; i < burst; i++) fabric.receive(m.slot, m.port, frameFrom(m), now);
		} else if (action < 0.55) {
			const at = pick(ports);
			const values = pick(wears);
			log(`wear ${at.slot}:${at.port} ${JSON.stringify(values)}`);
			fabric.setConditions(at.slot, at.port, conditions(values));
		} else if (action < 0.6) {
			const at = pick(ports);
			const up = rng() < 0.6;
			log(`link ${at.slot}:${at.port} ${up}`);
			fabric.setLink(at.slot, at.port, up);
		} else if (action < 0.62) {
			const at = pick(ring.flat());
			const trunk = rng() < 0.5;
			log(`vlan ${at.slot}:${at.port} ${trunk}`);
			fabric.setVlan(
				at.slot,
				at.port,
				trunk ? { mode: "trunk", native: 1 as VlanId, allowed: "all" } : { mode: "access", vlan: 1 as VlanId },
			);
		} else if (action < 0.64) {
			const m = pick(machines);
			log(`plug m${m.n} ${!m.plugged}`);
			if (m.plugged) fabric.detach(m.slot, m.port);
			else plug(m);
			m.plugged = !m.plugged;
		} else if (action < 0.65) {
			const [a, b] = pick(ring);
			const cabled = fabric.farEnd(a.slot, a.port) !== null;
			log(`cable ${a.slot}:${a.port} ${!cabled}`);
			if (cabled) fabric.detach(a.slot, a.port);
			else fabric.cable(a, b);
		} else {
			const turns = fabric.drain(now, 1 + Math.floor(rng() * 48));
			log(`drain ${now} ${turns}`);
		}
		log(`state ${fabric.waiting} ${fabric.busy} ${fabric.next()} ${fabric.timer()}`);
	}
	for (let i = 0; i < 400 && (fabric.busy || fabric.waiting > 0); i++) {
		const next = fabric.next();
		now = Math.max(now + 1, next > 0 ? next : now);
		log(`flush ${now} ${fabric.drain(now, 1024)} ${fabric.waiting}`);
	}
	for (const slot of slots) {
		log(`totals ${slot} ${JSON.stringify(fabric.totals(slot))} ${JSON.stringify(fabric.storm(slot, now))}`);
		log(`table ${slot} ${JSON.stringify(fabric.macTable(slot, now))}`);
		for (let port = 1; port <= 8; port++) {
			const p = port as PortNo;
			log(`port ${slot}:${p} ${JSON.stringify(fabric.counters(slot, p))} ${JSON.stringify(fabric.carried(slot, p))}`);
		}
	}
	return { lines: trace.length, digest: createHash("sha256").update(trace.join("\n")).digest("hex").slice(0, 16) };
}

// Taken from the fabric before its cable queues were reworked. A change to what any of these runs delivers, when,
// or in what order, is a change of behaviour, and the digest says so.
describe("a seeded run through the fabric delivers what it did", () => {
	test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])("seed %i", (seed) => {
		expect(replay(seed)).toMatchSnapshot();
	});
});
