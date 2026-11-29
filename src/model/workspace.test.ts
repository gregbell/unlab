import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import {
	address,
	emptyLab,
	hasStopped,
	IMAGES,
	isReady,
	labWith,
	linkEvent,
	machine,
	power,
	run,
	spawnEvent,
	switchNamed,
	WIDE,
	withSwitches,
} from "../../test/support/model.ts";
import { port0 } from "../../test/support/ports.ts";
import { labEvent, labIntents } from "./lab-arbitrary.ts";
import { addressText } from "./selectors.ts";
import { DEFAULT_SWITCH, MAX_CPUS, MAX_MEM_MIB } from "./types.ts";
import { initialState } from "./update.ts";
import { restoreWorkspace, saveWorkspace, workspaceSaver } from "./workspace.ts";

test("the agent's policies and pause come back, and what the last browser made of the tools does not", () => {
	const s = run(
		labWith(1),
		{ type: "ui/policy", tool: "link_set", policy: "off" },
		{ type: "ui/tools-paused", paused: true },
	);
	expect(s.agent.webmcp).toEqual(emptyLab().agent.webmcp);
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), saveWorkspace(s));
	expect(state.agent.policies.link_set).toBe("off");
	expect(state.agent.paused).toBe(true);
	expect(state.agent.webmcp).toEqual({ kind: "absent" });
});

test("each NIC comes back on its own port, cut or unplugged as it was", () => {
	let s = labWith(1);
	s = run(s, spawnEvent(s, 1, { net: ["switch0", "none", "switch0"] }), isReady("node2"));
	s = run(s, linkEvent(s, false, { machine: "node2", nic: 2 }));
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), saveWorkspace(s));
	expect(machine(state, "node2")).toMatchObject({
		spec: { gateway: true, nics: [{ net: "switch0" }, { net: "none" }, { net: "switch0" }] },
		life: {
			phase: "booting",
			plugs: [
				{ kind: "port", port: port0(2), link: "up" },
				{ kind: "none" },
				{ kind: "port", port: port0(3), link: "cut" },
			],
		},
	});
	expect(machine(state, "node1").spec.nics).toEqual([{ net: "switch0", address: address("10.88.0.11/24") }]);
});

test("a machine that is off, or was stopping to be, comes back off with its cables; one that was rebooting boots", () => {
	let s = labWith(3);
	s = run(s, linkEvent(s, false, "node1"), power("off", "node1"), hasStopped("node1"));
	s = run(s, power("off", "node2"), power("reboot", "node3"));
	const { state, effects } = restoreWorkspace(initialState(IMAGES, WIDE), saveWorkspace(s));
	expect(state.rail.map((name) => machine(state, name).life)).toMatchObject([
		{ phase: "off", plugs: [{ kind: "port", port: port0(1), link: "cut" }] },
		{ phase: "off", plugs: [{ kind: "port", port: port0(2), link: "up" }] },
		{ phase: "booting", plugs: [{ kind: "port", port: port0(3), link: "up" }] },
	]);
	expect(effects.flatMap((e) => (e.type === "vm/boot" ? [e.machine] : []))).toEqual(["node3"]);
	expect(effects.flatMap((e) => (e.type === "port/attach" ? [e.port] : []))).toEqual([port0(1), port0(2), port0(3)]);
});

test("a machine comes back with the addresses and the gateway it was given", () => {
	let s = emptyLab();
	s = run(s, spawnEvent(s, 1, { net: ["switch0", "switch0"], addr: [null, "10.2.0.1/16"], gateway: false }));
	s = run(s, spawnEvent(s, 1, { net: "none", addr: ["192.168.7.9/30"], gateway: true }));
	const { state, effects } = restoreWorkspace(initialState(IMAGES, WIDE), saveWorkspace(s));
	for (const name of s.rail) expect(machine(state, name).spec).toMatchObject(machine(s, name).spec);
	expect(effects.flatMap((e) => (e.type === "vm/boot" ? [e.config.spec] : []))).toMatchObject(
		s.rail.map((name) => machine(s, name).spec),
	);
});

test("a lab of sixteen machines comes back as it was, two of them to a hue, and a saved lab of seventeen is refused", () => {
	let s = emptyLab();
	s = run(s, spawnEvent(s, 8));
	s = run(s, spawnEvent(s, 8, { net: "none" }));
	const saved = saveWorkspace(s);
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), saved);
	expect(state.rail).toEqual(s.rail);
	expect(state.rail.map((name) => machine(state, name).hue)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 6, 7, 8]);
	expect(state.rail.map((name) => machine(state, name).life.phase)).toEqual(s.rail.map(() => "booting"));

	const lab = JSON.parse(saved);
	const one = { ...lab.nodes[15], n: 17, name: "node17" };
	const seventeen = { ...lab, nextN: 18, nodes: [...lab.nodes, one], order: [...lab.order, "node17"] };
	expect(() => restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(seventeen))).toThrow("could not be read");
});

/** As main wrote it before a machine could have more than one NIC. */
const VERSION_1 = {
	version: 1,
	nextN: 4,
	nodes: [
		{ n: 1, hue: 1, image: "alpine", memMiB: 256, diskGiB: "4", cpus: 2, net: "switch0", port: 1, cut: false },
		{ n: 2, hue: 2, image: "debian", memMiB: 512, diskGiB: "8", cpus: 1, net: "switch0", port: 3, cut: true },
		{ n: 3, hue: 3, image: "alpine", memMiB: 256, diskGiB: "4", cpus: 1, net: "none", port: null, cut: false },
	],
	dock: "open",
	order: ["node1", "node2", "node3"],
	parked: [],
	focus: "node1",
	policies: {},
	paused: false,
};

test("a lab saved before machines had several NICs restores with one each, on the ports they had", () => {
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(VERSION_1));
	expect(state.rail.map((name) => [name, machine(state, name).spec.nics, machine(state, name).life])).toMatchObject([
		["node1", [{ net: "switch0" }], { phase: "booting", plugs: [{ kind: "port", port: port0(1), link: "up" }] }],
		["node2", [{ net: "switch0" }], { phase: "booting", plugs: [{ kind: "port", port: port0(3), link: "cut" }] }],
		["node3", [{ net: "none" }], { phase: "booting", plugs: [{ kind: "none" }] }],
	]);
	expect(machine(state, "node2").spec).toMatchObject({
		image: "debian",
		memMiB: 512,
		disks: { root: "8", extra: [] },
		cpus: 1,
	});
	expect(state.rail.map((name) => [addressText(machine(state, name)), machine(state, name).spec.gateway])).toEqual([
		["10.88.0.11", true],
		["10.88.0.12", true],
		["10.88.0.13", false],
	]);
	expect(JSON.parse(saveWorkspace(state))).toMatchObject({ version: 12, switches: ["switch0"] });
});

test("a lab saved before machines chose addresses restores with the ones they had", () => {
	const nics = [
		{ net: "switch0", port: 4, cut: false },
		{ net: "none", port: null, cut: false },
	];
	const saved = { ...VERSION_1, version: 2, nodes: [{ ...VERSION_1.nodes[1], nics }] };
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(saved));
	expect(machine(state, "node2").spec).toMatchObject({
		gateway: true,
		nics: [
			{ net: "switch0", address: address("10.88.0.12/24") },
			{ net: "none", address: null },
		],
	});
});

test("a machine comes back with its name, and the pane layout with it", () => {
	let s = labWith(1);
	s = run(s, spawnEvent(s, 1, { name: "web-1" }));
	const web = s.rail[1];
	s = run(s, isReady(web), { type: "cmd/focus", target: web, mode: "max" });
	const { state, effects } = restoreWorkspace(initialState(IMAGES, WIDE), saveWorkspace(s));
	expect(state.rail).toEqual(["node1", "web-1"]);
	expect(machine(state, web)).toMatchObject({ n: 2, mac: "52:54:00:88:00:0c", sessions: ["web-1:console"] });
	expect(state.keyboard).toEqual({ kind: "pane", machine: "web-1" });
	expect(state.panes.maximised).toMatchObject({ machine: "web-1" });
	expect(effects.flatMap((e) => (e.type === "vm/boot" ? [e.config.identity.name] : []))).toEqual(state.rail);
	expect(spawnEvent(state, 1)).toMatchObject({ plan: { machines: [{ identity: { name: "node3" } }] } });
});

test("a lab saved before machines had names restores each as node and its number", () => {
	const nics = [{ net: "switch0", port: 4, cut: false, address: "10.1.0.9/24" }];
	const saved = { ...VERSION_1, version: 3, nodes: [{ ...VERSION_1.nodes[1], gateway: false, nics }] };
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(saved));
	expect(state.rail).toEqual(["node2"]);
	expect(machine(state, "node2").spec).toMatchObject({ gateway: false, nics: [{ address: address("10.1.0.9/24") }] });
});

test("a machine comes back with its disks", () => {
	let s = emptyLab();
	s = run(s, spawnEvent(s, 1, { extra: [1, 64] }));
	const { effects } = restoreWorkspace(initialState(IMAGES, WIDE), saveWorkspace(s));
	expect(effects.flatMap((e) => (e.type === "vm/boot" ? [e.config.spec.disks] : []))).toEqual([
		{ root: "4", extra: [1, 64] },
	]);
});

const VERSION_4 = {
	...VERSION_1,
	version: 4,
	nodes: [
		{
			...{ n: 1, name: "web", hue: 1, image: "alpine", memMiB: 256, diskGiB: "16", cpus: 2, gateway: true },
			nics: [{ net: "switch0", port: 1, cut: false, address: null }],
		},
	],
};

test("a lab saved before machines had extra disks restores with the root disk it had", () => {
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(VERSION_4));
	expect(machine(state, state.rail[0])).toMatchObject({ name: "web", spec: { disks: { root: "16", extra: [] } } });
	expect(JSON.parse(saveWorkspace(state))).toMatchObject({
		version: 12,
		nodes: [{ disks: { root: "16", extra: [] } }],
	});
});

test.each([
	undefined,
	{ root: "4" },
	{ root: "5", extra: [] },
	{ root: "4", extra: [0] },
	{ root: "4", extra: [65] },
	{ root: "4", extra: ["1"] },
	{ root: "4", extra: [1, 1, 1, 1, 1] },
])("a saved machine with the disks %j is refused", (disks) => {
	const saved = { ...VERSION_4, version: 5, nodes: [{ ...VERSION_4.nodes[0], disks }] };
	expect(() => restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(saved))).toThrow("could not be read");
});

test.each([["node2"], ["Web"], ["node01"], [""], [7], [undefined], ["twin", "twin"]])(
	"a saved machine called %j is refused",
	(...names) => {
		const nodes = names.map((name, i) => ({ ...VERSION_1.nodes[i === 0 ? 0 : 2], name, gateway: false, nics: [] }));
		const nics = [{ net: "none", port: null, cut: false, address: null }];
		const saved = { ...VERSION_1, version: 4, nodes: nodes.map((node) => ({ ...node, nics })) };
		expect(() => restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(saved))).toThrow("could not be read");
	},
);

test.each(["10.1.0.1", "10.1.0.0/24", "10.1.0.1/33", "", 7, undefined])(
	"a saved machine with the address %j is refused",
	(bad) => {
		const nics = [{ net: "switch0", port: 4, cut: false, address: bad }];
		const saved = { ...VERSION_1, version: 4, nodes: [{ ...VERSION_1.nodes[0], name: "node1", gateway: true, nics }] };
		expect(() => restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(saved))).toThrow("could not be read");
	},
);

test.each([
	["no NICs", []],
	["more NICs than a machine can have", Array.from({ length: 5 }, () => ({ net: "none", port: null, cut: false }))],
	[
		"two NICs on one port",
		[
			{ net: "switch0", port: 4, cut: false },
			{ net: "switch0", port: 4, cut: false },
		],
	],
	["a port the switch does not have", [{ net: "switch0", port: 9, cut: false }]],
	["a NIC on a network there is not", [{ net: "switch1", port: null, cut: false }]],
])("a saved machine with %s is refused", (_why, nics) => {
	const saved = { ...VERSION_1, version: 2, nodes: [{ ...VERSION_1.nodes[0], nics }] };
	expect(() => restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(saved))).toThrow("could not be read");
});

describe("a lab with several switches", () => {
	const lan = switchNamed("lan");
	const saved = () => {
		let s = withSwitches(emptyLab(), lan, switchNamed("switch2"));
		s = run(s, spawnEvent(s, 1, { net: [lan, DEFAULT_SWITCH, lan] }), isReady("node1"));
		return run(s, linkEvent(s, false, { machine: "node1", nic: 2 }));
	};
	const reopened = (change: (lab: Record<string, unknown> & { nodes: Record<string, unknown>[] }) => void) => {
		const lab = JSON.parse(saveWorkspace(saved()));
		change(lab);
		return restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(lab));
	};

	test("comes back with each of them, and each cable on the one it was plugged into", () => {
		const { state, effects } = reopened(() => {});
		expect(state.switches).toEqual(["switch0", "lan", "switch2"]);
		expect(machine(state, "node1").spec.nics.map(({ net }) => net)).toEqual(["lan", "switch0", "lan"]);
		expect(machine(state, "node1").life).toMatchObject({
			plugs: [
				{ kind: "port", port: { switch: "lan", port: 1 }, link: "up" },
				{ kind: "port", port: port0(1), link: "up" },
				{ kind: "port", port: { switch: "lan", port: 2 }, link: "cut" },
			],
		});
		expect(effects.flatMap((e) => (e.type === "port/attach" ? [e.port] : []))).toEqual([
			{ switch: "lan", port: 1 },
			port0(1),
			{ switch: "lan", port: 2 },
		]);
	});

	test.each<[string, unknown]>([
		["none of them", undefined],
		["another in the default one's place", ["wan", "lan"]],
		["two of one name", ["switch0", "lan", "lan"]],
		["a name that is no hostname", ["switch0", "lan", "The LAN"]],
		["a name that means something else", ["switch0", "lan", "none"]],
		["a name that the lab gives machines", ["switch0", "lan", "node7"]],
		["a name that is no text", ["switch0", "lan", 2]],
		["the name of one of its machines", ["switch0", "lan", "web"]],
		["none of the name that a NIC is on", ["switch0", "switch2"]],
	])("is refused with %s", (_why, switches) => {
		const change = (lab: Record<string, unknown> & { nodes: Record<string, unknown>[] }) => {
			lab.nodes[0].name = "web";
			lab.switches = switches;
		};
		expect(() => reopened(change)).toThrow("could not be read");
	});

	test.each<[string, unknown]>([
		["a switch there is not", { switch: "switch1", port: 1 }],
		["a port there is not", { switch: "lan", port: 9 }],
		["another NIC's port", { switch: "lan", port: 1 }],
		["a number", 3],
	])("is refused with a cable in %s", (_why, port) => {
		const change = ({ nodes: [node] }: { nodes: Record<string, unknown>[] }) => {
			node.nics = (node.nics as object[]).map((nic, i) => (i === 2 ? { ...nic, port } : nic));
		};
		expect(() => reopened(change)).toThrow("could not be read");
	});
});

test.each(["open", "collapsed"])("a lab saved with its one dock %s restores", (dock) => {
	const { state } = restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify({ ...VERSION_1, dock }));
	expect(state.rail).toEqual(["node1", "node2", "node3"]);
	expect(JSON.parse(saveWorkspace(state))).not.toHaveProperty("dock");
});

/** As a version with a switch panel and a dock saved it, with the switch it showed and the panels it had open. */
const WITH_PANELS = {
	version: 12,
	nextN: 3,
	switches: ["switch0", "lan"],
	shown: "lan",
	cables: [],
	vlans: [],
	stp: [],
	priorities: {},
	costs: [],
	nodes: [
		{
			n: 1,
			name: "node1",
			hue: 1,
			image: "alpine",
			memMiB: 256,
			disks: {
				root: "4",
				extra: [],
			},
			gateway: true,
			nics: [
				{
					net: "switch0",
					address: "10.88.0.11/24",
					port: {
						switch: "switch0",
						port: 1,
					},
					cut: false,
					conditions: {},
				},
			],
			sets: {
				live: 0,
				next: 1,
				checkpoints: [],
			},
		},
		{
			n: 2,
			name: "node2",
			hue: 2,
			image: "alpine",
			memMiB: 256,
			disks: {
				root: "4",
				extra: [],
			},
			gateway: true,
			nics: [
				{
					net: "switch0",
					address: "10.88.0.12/24",
					port: {
						switch: "switch0",
						port: 2,
					},
					cut: true,
					conditions: {},
				},
			],
			sets: {
				live: 0,
				next: 1,
				checkpoints: [],
			},
		},
	],
	panels: ["switch0"],
	order: ["node1", "node2"],
	parked: ["node2"],
	focus: "node1",
	paused: false,
	policies: { machines_spawn: "run" },
};

test("a lab saved with a switch panel and a dock restores, and saves again without them", () => {
	const { state, effects } = restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(WITH_PANELS));
	expect(state.switches).toEqual(["switch0", "lan"]);
	expect(state.rail).toEqual(["node1", "node2"]);
	expect(machine(state, "node2").life).toMatchObject({ plugs: [{ kind: "port", port: port0(2), link: "cut" }] });
	expect(state.keyboard).toEqual({ kind: "pane", machine: "node1" });
	expect(state.panes.parked).toEqual({ node2: "user" });
	expect(state.agent.policies.machines_spawn).toBe("run");
	expect(effects.flatMap((e) => (e.type === "vm/boot" ? [e.config.identity.name] : []))).toEqual(["node1", "node2"]);
	const again = JSON.parse(saveWorkspace(state));
	expect(again).not.toHaveProperty("shown");
	expect(again).not.toHaveProperty("panels");
	expect(again).toMatchObject({
		version: WITH_PANELS.version,
		switches: ["switch0", "lan"],
		order: ["node1", "node2"],
	});
	expect(restoreWorkspace(initialState(IMAGES, WIDE), JSON.stringify(again)).state.rail).toEqual(["node1", "node2"]);
});

describe("a lab the app saved", () => {
	const reopen = (saved: string) => saveWorkspace(restoreWorkspace(initialState(IMAGES, WIDE), saved).state);
	/** As saved, but for the set that each restore cut short by a reload writes to, which is a new one each time. */
	const opened = (saved: string) => {
		const lab = JSON.parse(saved);
		for (const node of lab.nodes) if (node.restore !== undefined) node.sets.next = undefined;
		return lab;
	};

	test("opens again whatever was done in it, and opens the same each time after", () => {
		fc.assert(
			fc.property(labIntents, (intents) => {
				let s = emptyLab();
				for (const intent of intents) {
					const event = labEvent(intent, s);
					if (event) s = run(s, event);
				}
				const saved = saveWorkspace(s);
				const once = reopen(saved);
				expect(opened(reopen(once))).toEqual(opened(once));
			}),
			{ numRuns: 300 },
		);
	});

	test.each(Array.from({ length: 11 }, (_, i) => i + 1))(
		"by version %i opens, and opens the same each time after",
		(version) => {
			const saved = readFileSync(
				new URL(`../../test/fixtures/saved-labs/version-${version}.json`, import.meta.url),
				"utf8",
			);
			const once = reopen(saved);
			expect(JSON.parse(once)).toMatchObject({ version: 12 });
			expect(opened(reopen(once))).toEqual(opened(once));
		},
	);
});

describe("a saved lab that no spawn could have made", () => {
	const open = (raw: string) => () => restoreWorkspace(initialState(IMAGES, WIDE), raw);
	const two = () => {
		let s = emptyLab();
		s = run(s, spawnEvent(s, 1, { net: ["switch0", "switch0"], addr: ["10.1.0.1/24", "10.2.0.1/24"], gateway: false }));
		return JSON.parse(saveWorkspace(run(s, spawnEvent(s, 1, { addr: ["10.1.0.2/24"], gateway: false }))));
	};
	const changed = (change: (lab: ReturnType<typeof two>) => void) => {
		const lab = two();
		change(lab);
		return JSON.stringify(lab);
	};

	test("opens when it is as a spawn made it", () => {
		expect(open(JSON.stringify(two()))().state.rail).toEqual(["node1", "node2"]);
	});

	test("is refused, and the refusal says which machine and which of its fields", () => {
		const refusals: [string, (lab: ReturnType<typeof two>) => void][] = [
			["nodes[1].memMiB", (lab) => (lab.nodes[1].memMiB = MAX_MEM_MIB + 1)],
			["nodes[0].cpus", (lab) => (lab.nodes[0].cpus = MAX_CPUS + 1)],
			["nodes[1].nics[0].address", (lab) => (lab.nodes[1].nics[0].address = "10.1.0.1/24")],
			["nodes[0].nics[1].address", (lab) => (lab.nodes[0].nics[1].address = "10.1.0.9/16")],
			[
				"nodes[1].nics[0].address",
				(lab) => {
					lab.nodes[1].nics[0].address = "10.0.2.20/24";
					lab.nodes[1].gateway = true;
				},
			],
		];
		for (const [at, change] of refusals) expect(open(changed(change)), at).toThrow(`could not be read (${at})`);
	});
});

test("a saved lab that cannot be read is refused, and the refusal says where in it", () => {
	const lab = JSON.parse(saveWorkspace(labWith(1)));
	const refusals: [string, string][] = [
		["not JSON", "{"],
		["version", JSON.stringify({ ...lab, version: 13 })],
		[
			"nodes[0].nics[0].port.port",
			JSON.stringify({
				...lab,
				nodes: [{ ...lab.nodes[0], nics: [{ ...lab.nodes[0].nics[0], port: { switch: "switch0", port: 9 } }] }],
			}),
		],
		[
			"vlans[0].trunk.native",
			JSON.stringify({ ...lab, vlans: [{ port: port0(1), trunk: { allowed: "all", native: 0 } }] }),
		],
		["nodes[0].sets.checkpoints", JSON.stringify({ ...lab, nodes: [{ ...lab.nodes[0], sets: { live: 0, next: 1 } }] })],
		["nextN", JSON.stringify({ ...lab, nextN: 1 })],
	];
	for (const [at, raw] of refusals) {
		expect(() => restoreWorkspace(initialState(IMAGES, WIDE), raw), at).toThrow(
			`The saved Unlab workspace could not be read (${at}). Its disks and settings have been kept.`,
		);
	}
});

describe("workspaceSaver", () => {
	test("serializes the lab again only once something it saves has changed, not on a tick of the clock", () => {
		const save = workspaceSaver();
		const s = labWith(2);
		const stringify = vi.spyOn(JSON, "stringify");
		try {
			const text = save(s);
			expect(save(run(s, { type: "tick", now: s.now + 1000 }, { type: "tick", now: s.now + 2000 }))).toBe(text);
			expect(stringify).toHaveBeenCalledTimes(1);
			const cut = run(s, linkEvent(s, false, "node1"));
			const after = save(cut);
			expect(stringify).toHaveBeenCalledTimes(2);
			stringify.mockRestore();
			expect(after).toBe(saveWorkspace(cut));
			expect(after).not.toBe(text);
		} finally {
			stringify.mockRestore();
		}
	});

	test("saves what saveWorkspace saves after any run of events", () => {
		fc.assert(
			fc.property(labIntents, (intents) => {
				const save = workspaceSaver();
				let s = emptyLab();
				for (const intent of intents) {
					const event = labEvent(intent, s);
					if (event) s = run(s, event);
					expect(save(s)).toBe(saveWorkspace(s));
				}
			}),
			{ numRuns: 200 },
		);
	});
});
