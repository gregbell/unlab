// The phase 3 gate. The recorded command set of test/fixtures/scenarios/three-node-cluster.md, typed into the bar of a
// lab that a CLI links to the internet, builds a Kubernetes cluster of three nodes. The nodes download k3s and their
// images, so the run takes minutes, and it runs only with UNLAB_K3S=1: npx playwright test e2e/gate-cluster.spec.ts.
// The scan of what the lab names runs in every suite.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ListedMachine, Topology } from "../src/commands/index.ts";
import { decode } from "../src/net/index.ts";
import { chromiumExecutable } from "../test/support/chromium.ts";
import { buildCli, freePort, TestCli } from "../test/support/cli.ts";
import { inGuests, scenarioLines, waitsForMachines, wiringOf } from "../test/support/scenario.ts";
import { shell, typed } from "./lab.ts";
import { call } from "./webmcp.ts";

const ORIGIN = `http://localhost:${process.env.E2E_PORT ?? 4173}`;

test.use({
	launchOptions: { executablePath: chromiumExecutable(), args: ["--enable-features=WebMCP"] },
});
test.beforeAll(buildCli);

let cli: TestCli;
test.beforeEach(async () => {
	cli = new TestCli(await freePort(), { origin: ORIGIN });
});
test.afterEach(() => cli.close());

/** What the lab and its CLI must not name: the cluster is built with what any guest program is built with. */
const CLUSTER_WORDS = /kubernetes|k3s|kubectl/i;

/** A text that the lab or its CLI shows a person or an agent, and where. */
interface Shown {
	readonly where: string;
	readonly text: string;
}

test("no command, option, agent tool or help text of the lab or its CLI names Kubernetes, k3s or kubectl", async ({
	page,
}) => {
	const mcp = cli.mcp();
	const shown: Shown[] = [{ where: "mcp initialize", text: JSON.stringify(await mcp.begin()) }];
	await expect.poll(() => cli.answers()).toBe(true);
	await page.goto(`/#cli=${cli.port}`);
	await expect.poll(() => mcp.tools()).toContain("lab_help");

	const verbs = ((await call(page, "lab_help", {})) as { data: { verb: string }[] }).data.map(({ verb }) => verb);
	shown.push({ where: "help", text: JSON.stringify(await call(page, "lab_help", {})) });
	for (const verb of verbs) {
		shown.push({ where: `help ${verb}`, text: JSON.stringify(await call(page, "lab_help", { verb })) });
	}
	const inPage = await page.evaluate(async () =>
		(await document.modelContext.getTools()).map((tool) => {
			const { name, title, description, inputSchema, annotations } = tool as unknown as Record<string, unknown>;
			return { name: String(name), text: JSON.stringify({ name, title, description, inputSchema, annotations }) };
		}),
	);
	shown.push(...inPage.map(({ name, text }) => ({ where: `tool ${name}`, text })));
	const { tools } = (await mcp.request("tools/list")).result as { tools: { name: string }[] };
	shown.push(...tools.map((tool) => ({ where: `mcp tool ${tool.name}`, text: JSON.stringify(tool) })));

	const cliHelp = (await cli.once("help")).stdout;
	const own = cliHelp
		.slice(cliHelp.indexOf("And the CLI's own:"))
		.split("\n")
		.slice(1)
		.flatMap((line) => line.split(" ")[0] || []);
	shown.push({ where: "npx unlab.run --help", text: (await cli.once("--help")).stdout });
	shown.push({ where: "npx unlab.run help", text: cliHelp });
	for (const word of own) {
		shown.push({ where: `npx unlab.run help ${word}`, text: (await cli.once("help", word)).stdout });
	}

	// A scan that read nothing would pass, so it must have read the verbs with their options, both lists of tools, and the CLI's own commands.
	expect(verbs).toEqual(expect.arrayContaining(["spawn", "exec", "capture"]));
	expect(shown.find(({ where }) => where === "help spawn")?.text).toContain("--extra-disk");
	for (const listed of [inPage, tools]) {
		expect(listed.map(({ name }) => name)).toEqual(expect.arrayContaining(["machines_spawn", "shell_exec"]));
	}
	expect(own).toEqual(expect.arrayContaining(["ssh", "forward"]));
	for (const { where, text } of shown) expect(text.length, where).toBeGreaterThan(20);

	expect(shown.filter(({ text }) => CLUSTER_WORDS.test(text)).map(({ where }) => where)).toEqual([]);
});

const LINES = scenarioLines("three-node-cluster");
/** The last line that waits on nodes: it ends once all three are Ready. */
const NODES_READY = LINES.findLastIndex((line) => line.includes("--for=condition=Ready node/"));
const NODES = { server: "10.88.0.11", agent1: "10.88.0.12", agent2: "10.88.0.13" } as const;
const NAMES = Object.keys(NODES) as (keyof typeof NODES)[];
/** A guest line of the set may wait this long: k3s and each image are downloaded. */
const GUEST_MS = 16 * 60_000;
/** Flannel's VXLAN port, and where the frame inside begins: after Ethernet, IPv4 with no options, UDP and VXLAN headers. */
const VXLAN_PORT = 8472;
const INNER = 14 + 20 + 8 + 8;

const bar = (page: Page) => page.locator("unlab-command-bar");

const machines = async (page: Page) => ((await call(page, "machines_list", {})) as { data: ListedMachine[] }).data;

const allReady = (page: Page) =>
	expect
		.poll(async () => (await machines(page)).every(({ state }) => state === "ready"), { timeout: 120_000 })
		.toBe(true);

/** A line typed into the command bar. One that runs in guests leaves its results open until each is done. */
async function run(page: Page, line: string): Promise<void> {
	if (waitsForMachines(line)) await allReady(page);
	await typed(page, line);
	if (inGuests(line)) {
		const named = line.split(" ")[1];
		const targets = named === "all" ? NAMES.length : named.split(",").length;
		const results = bar(page).locator(".machine-result");
		await expect(results.or(bar(page).getByRole("alert")).first(), line).toBeVisible({ timeout: GUEST_MS });
		await expect(results.locator('.status[data-ok="true"]'), line).toHaveCount(targets);
		await page.keyboard.press("Escape");
	}
	await expect(bar(page).getByRole("alert")).toHaveCount(0);
	await expect(bar(page)).not.toHaveAttribute("open");
}

/** What a command printed in a node's console, without the kernel's own messages, which a console also shows. */
async function printed(page: Page, node: string, command: string): Promise<string> {
	const { exitCode, output } = await shell(page, node, command);
	expect(exitCode, `${node}: ${command}\n${output}`).toBe(0);
	return output
		.split("\n")
		.filter((line) => !/^\[ *\d+\.\d+\] /.test(line))
		.join("\n")
		.trim();
}

/** What kubectl prints on the server, as rows of words. */
async function kubectl(page: Page, args: string): Promise<string[][]> {
	const said = await printed(page, "server", `sudo k3s kubectl ${args}`);
	return said === "" ? [] : said.split("\n").map((row) => row.trim().split(/\s+/));
}

/** Without a port that the sender chose for itself. */
const end = (text: string) => text.replace(new RegExp(`:(?!(${VXLAN_PORT}|8080)$)\\d+$`), "");

/** Each UDP packet on a cable as `node > node:port carries TCP pod > pod:port`: its own ends, and those of the packet inside it. */
async function tunnelled(page: Page, cable: string): Promise<string[]> {
	const reply = (await call(page, "capture_save", { filter: `udp ${cable}` })) as { data?: { bytes: string } };
	if (!reply.data) throw new Error(`capture_save udp ${cable}: ${JSON.stringify(reply)}`);
	const bytes = Buffer.from(reply.data.bytes, "base64");
	const packets: string[] = [];
	for (let o = 24; o < bytes.length; o += 16 + bytes.readUInt32LE(o + 8)) {
		const frame = bytes.subarray(o + 16, o + 16 + bytes.readUInt32LE(o + 8));
		const outer = decode(frame);
		const inner = decode(frame.subarray(INNER));
		packets.push(`${end(outer.src)} > ${end(outer.dst)} carries ${inner.proto} ${end(inner.src)} > ${end(inner.dst)}`);
	}
	return packets;
}

test("the recorded command set, typed into the bar of a lab that the CLI links, builds a cluster of three nodes: all are Ready, a pod reaches a pod on another node by its address, a service answers where none of its pods run, and the cable between two nodes carries the pods' packets in UDP between the nodes' addresses", async ({
	page,
}, testInfo) => {
	test.skip(!process.env.UNLAB_K3S, "It downloads k3s and images for minutes, so it runs only with UNLAB_K3S=1.");
	test.setTimeout(25 * 60_000);
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	const session = cli.start();
	await session.shows("Waiting for the lab");
	await page.goto(`/#cli=${cli.port}`);
	await session.shows("Linked to the lab, which has no machines yet.");

	const started = Date.now();
	const seconds = () => (Date.now() - started) / 1000;
	for (const line of LINES.slice(0, NODES_READY + 1)) await run(page, line);
	const readySeconds = seconds();

	const { topology, given } =
		await test.step("box 1: spawn and guest commands alone put three machines on one switch, each with the internet", async () => {
			expect([...new Set(LINES.map((line) => line.split(" ")[0]))]).toEqual(["spawn", "exec"]);
			const { data: topology } = (await call(page, "topology_read", {})) as { data: Topology };
			expect(wiringOf(topology)).toEqual(
				NAMES.flatMap((name, i) =>
					["eth0", "eth1"].map((nic, n) => `switch0:${2 * i + n + 1} ${name}:${nic} up {"mode":"access","vlan":1} {}`),
				),
			);
			const given = await machines(page);
			expect(given.map(({ name, state, internet, address }) => [name, state, internet, address])).toEqual(
				NAMES.map((name) => [name, "ready", true, NODES[name]]),
			);
			return { topology, given };
		});

	await test.step("box 2: a server and two agents are Ready, each at its lab address with kube-proxy and flannel's VXLAN", async () => {
		const columns = [
			"NAME:.metadata.name",
			'READY:.status.conditions[?(@.type=="Ready")].status',
			'ADDRESS:.status.addresses[?(@.type=="InternalIP")].address',
			"SERVER:.metadata.labels.node-role\\.kubernetes\\.io/control-plane",
			"BACKEND:.metadata.annotations.flannel\\.alpha\\.coreos\\.com/backend-type",
			"FLANNEL:.metadata.annotations.flannel\\.alpha\\.coreos\\.com/public-ip",
		];
		expect(await kubectl(page, `get nodes --no-headers -o 'custom-columns=${columns.join(",")}'`)).toEqual([
			["agent1", "True", NODES.agent1, "<none>", "vxlan", NODES.agent1],
			["agent2", "True", NODES.agent2, "<none>", "vxlan", NODES.agent2],
			["server", "True", NODES.server, "true", "vxlan", NODES.server],
		]);
		for (const name of NAMES) {
			expect(await printed(page, name, "grep -c 'Running kube-proxy' k3s.log; ip -d link show flannel.1")).toMatch(
				new RegExp(`^1\\n[^]*vxlan id 1 local ${NODES[name].replaceAll(".", "\\.")} dev eth1 .*dstport ${VXLAN_PORT} `),
			);
		}
	});

	for (const line of LINES.slice(NODES_READY + 1)) await run(page, line);
	const builtSeconds = seconds();
	const fetched = (from: string, ip: string) =>
		printed(page, "server", `sudo k3s kubectl exec ${from} -- wget -T 10 -qO- http://${ip}:8080/hostname`);

	const { web1, web2 } =
		await test.step("box 3: pods run on all three nodes, and one reaches another on another node by its pod address", async () => {
			const pods = await kubectl(
				page,
				"get pods --no-headers -o custom-columns=NAME:.metadata.name,PHASE:.status.phase,NODE:.spec.nodeName,IP:.status.podIP",
			);
			expect(pods.map(([name, phase, node]) => [name, phase, node])).toEqual([
				["client", "Running", "server"],
				["web1", "Running", "agent1"],
				["web2", "Running", "agent2"],
			]);
			const [client, web1, web2] = pods.map(([, , , ip]) => ip);
			for (const ip of [client, web1, web2]) expect(ip).toMatch(/^10\.42\.\d+\.\d+$/);
			expect(new Set([client, web1, web2].map((ip) => ip.split(".")[2])).size).toBe(3);
			expect(await fetched("web2", web1)).toBe("web1");
			expect(await fetched("web1", web2)).toBe("web2");
			return { web1, web2 };
		});

	await test.step("box 4: the service answers a pod on the server, which runs neither of the service's pods, from both of them", async () => {
		expect(
			(await kubectl(page, "get pods --no-headers -l app=web -o custom-columns=NODE:.spec.nodeName")).flat(),
		).toEqual(["agent1", "agent2"]);
		const answer = "sudo k3s kubectl exec client -- wget -T 5 -qO- http://web/hostname";
		await expect
			.poll(async () => (await shell(page, "server", answer)).output.trim(), { timeout: 120_000 })
			.toMatch(/^web[12]$/);
		const answers = await printed(
			page,
			"server",
			`sudo k3s kubectl exec client -- sh -c 'for i in $(seq 20); do wget -T 10 -qO- http://web/hostname; done'`,
		);
		expect(answers.split("\n")).toHaveLength(20);
		expect([...new Set(answers.split("\n"))].sort()).toEqual(["web1", "web2"]);
	});

	await test.step("box 5: the capture on the cable of agent1's eth1 has the two pods' packets in UDP between the nodes' addresses", async () => {
		const port = topology.switches[0].ports.find(
			({ cable }) => cable?.to.kind === "nic" && cable.to.machine === "agent1" && cable.to.nic === "eth1",
		)?.port;
		expect(await fetched("web1", web2)).toBe("web2");
		const packets = await tunnelled(page, `switch0:${port}`);
		expect(packets).toEqual(
			expect.arrayContaining([
				`${NODES.agent1} > ${NODES.agent2}:${VXLAN_PORT} carries TCP ${web1} > ${web2}:8080`,
				`${NODES.agent2} > ${NODES.agent1}:${VXLAN_PORT} carries TCP ${web2}:8080 > ${web1}`,
			]),
		);
		const betweenNodes = [NODES.server, NODES.agent2].flatMap((other) => [
			`${NODES.agent1} > ${other}:${VXLAN_PORT}`,
			`${other} > ${NODES.agent1}:${VXLAN_PORT}`,
		]);
		expect(packets.filter((packet) => !betweenNodes.includes(packet.split(" carries ")[0]))).toEqual([]);
		const { rows } = (await call(page, "capture_read", { filter: `udp switch0:${port} agent2`, limit: 1000 })) as {
			rows: { proto: string; from: { name?: string; nic?: string }; to: { name?: string; nic?: string } }[];
		};
		const ends = rows.map(({ proto, from, to }) => `${proto} ${from.name}:${from.nic} > ${to.name}:${to.nic}`);
		expect([...new Set(ends)].sort()).toEqual(["UDP agent1:eth1 > agent2:eth1", "UDP agent2:eth1 > agent1:eth1"]);
	});

	await test.step("box 7: the record of what each node was given, and how long the three took to be Ready", async () => {
		const used: string[] = [];
		for (const name of NAMES) used.push(`${name} ${await printed(page, name, "free -m | awk 'NR==2 {print $3}'")} MiB`);
		const total = given.reduce((sum, { memoryMiB }) => sum + memoryMiB, 0);
		const record = [
			`three nodes on one switch were given ${given.map(({ name, memoryMiB }) => `${name} ${memoryMiB} MiB`).join(", ")}: ${total} MiB in all`,
			`all three were Ready ${readySeconds.toFixed(0)} s after the first command, and the pods and the service ran after ${builtSeconds.toFixed(0)} s`,
			`with the pods running, the nodes used ${used.join(", ")}`,
			`the host has ${availableParallelism()} CPUs`,
		].join("\n");
		process.stdout.write(`${record}\n`);
		await testInfo.attach("three-node-cluster.txt", { body: record, contentType: "text/plain" });
		mkdirSync(testInfo.project.outputDir, { recursive: true });
		writeFileSync(join(testInfo.project.outputDir, "three-node-cluster.txt"), `${record}\n`);
		if (process.env.GITHUB_STEP_SUMMARY)
			appendFileSync(
				process.env.GITHUB_STEP_SUMMARY,
				`### A cluster of three nodes\n\n${record.replaceAll("\n", "  \n")}\n`,
			);
	});
	expect(errors).toEqual([]);
});
