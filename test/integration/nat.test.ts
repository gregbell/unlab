// A router that translates addresses between an inside and an outside, made with nftables and iptables in a guest, on real kernels.
import { afterEach, describe, expect, test } from "vitest";
import type { PortVlan, VlanId } from "../../src/model/types.ts";
import { decode } from "../../src/net/index.ts";
import { bootLab, type TestLab, type TestMachine } from "./lab.ts";

const running: TestLab[] = [];
afterEach(async () => {
	await Promise.all(running.splice(0).map((l) => l.stop()));
});

const INSIDE_VLAN: PortVlan = { mode: "access", vlan: 2 as VlanId };

/**
 * node1 outside, with no way to the inside network; node3 inside, in 10.2.0.0/24 on a VLAN of its own;
 * node2 between them, its eth0 (port 2) outside as 10.88.0.12 and its eth1 (port 3) inside as 10.2.0.1, forwarding.
 */
async function natted(): Promise<{ lab: TestLab; outside: TestMachine; router: TestMachine; inside: TestMachine }> {
	const l = await bootLab([
		{ n: 1, ports: [1] },
		{ n: 2, ports: [2, 3], addr: ["10.88.0.12/24", "10.2.0.1/24"], gateway: true },
		{ n: 3, ports: [4], addr: ["10.2.0.3/24"] },
	]);
	running.push(l);
	l.sw.setVlan(3, INSIDE_VLAN);
	l.sw.setVlan(4, INSIDE_VLAN);
	const [outside, router, inside] = l.machines;
	await router.run("sysctl -w net.ipv4.ip_forward=1 && /usr/lib/kw/net wait");
	await inside.run("ip route add default via 10.2.0.1");
	return { lab: l, outside, router, inside };
}

async function load(machine: TestMachine, ruleset: string): Promise<void> {
	await machine.run(`apk add --quiet nftables && nft -f - <<'EOF'\n${ruleset}\nEOF`);
}

const MASQUERADE = `table ip nat {
	chain postrouting {
		type nat hook postrouting priority srcnat; policy accept;
		oifname "eth0" masquerade
	}
}`;

async function listening(machine: TestMachine, port: number): Promise<void> {
	await machine.run(
		`for i in $(seq 50); do grep -qi ":${port.toString(16)} .* 0A " /proc/net/tcp && exit 0; sleep 0.1; done; exit 1`,
	);
}

/** Has `server` answer one connection to `port` with a greeting, and returns once it listens. */
async function greet(server: TestMachine, port: number): Promise<void> {
	void server.exec(`echo hello-from-${server.name} | timeout 60 nc -l -p ${port}`);
	await listening(server, port);
}

/** What `client` reads from `address`:`port` within a few seconds, and whether it connected. */
const connect = (client: TestMachine, address: string, port: number) =>
	client.exec(`timeout 10 nc -w 4 ${address} ${port} < /dev/null`);

/** The TCP frames of the capture, each with the port of the cable it came in by. */
const tcpSeen = (l: TestLab) =>
	l.frames.map((e) => ({ port: e.from, ...decode(e.frame) })).filter((d) => d.proto === "TCP");

describe("NAT on a guest router", () => {
	test("with a masquerade rule, an inside machine reaches a server outside that has no way back to it", async () => {
		const { outside, router, inside } = await natted();
		await greet(outside, 9000);
		const untranslated = await connect(inside, "10.88.0.11", 9000);
		expect(untranslated.exitCode).not.toBe(0);
		expect(untranslated.stdout).toBe("");

		await load(router, MASQUERADE);
		expect((await connect(inside, "10.88.0.11", 9000)).stdout).toBe("hello-from-node1\n");
	});

	test("for one connection, the inside cable carries the inside address and the outside cable the router's", async () => {
		const { lab: l, outside, router, inside } = await natted();
		await load(router, MASQUERADE);
		await greet(outside, 9000);
		l.frames.length = 0;
		expect((await connect(inside, "10.88.0.11", 9000)).stdout).toBe("hello-from-node1\n");

		const seen = tcpSeen(l);
		const syn = (port: number) =>
			seen.filter((d) => d.port === port && d.info.startsWith("[S]")).map(({ src, dst }) => ({ src, dst }));
		const [fromInside] = syn(4);
		expect(syn(4)).toEqual([{ src: expect.stringMatching(/^10\.2\.0\.3:\d+$/), dst: "10.88.0.11:9000" }]);
		expect(syn(2)).toEqual([{ src: expect.stringMatching(/^10\.88\.0\.12:\d+$/), dst: "10.88.0.11:9000" }]);
		const [fromRouter] = syn(2);
		const synAck = (port: number) =>
			seen.filter((d) => d.port === port && d.info.startsWith("[S.]")).map(({ src, dst }) => ({ src, dst }));
		expect(synAck(1)).toEqual([{ src: "10.88.0.11:9000", dst: fromRouter.src }]);
		expect(synAck(3)).toEqual([{ src: "10.88.0.11:9000", dst: fromInside.src }]);

		const outsideCable = seen.filter((d) => d.port === 1 || d.port === 2);
		expect(outsideCable.length).toBeGreaterThan(0);
		expect(outsideCable.filter((d) => d.src.startsWith("10.2.") || d.dst.startsWith("10.2."))).toEqual([]);
		const insideCable = seen.filter((d) => d.port === 3 || d.port === 4);
		expect(insideCable.filter((d) => d.src.startsWith("10.88.0.12") || d.dst.startsWith("10.88.0.12"))).toEqual([]);
	});

	test("a port-forward rule delivers a connection to the router's outside address to a server inside", async () => {
		const { lab: l, outside, router, inside } = await natted();
		await greet(inside, 9000);
		const unforwarded = await connect(outside, "10.88.0.12", 8080);
		expect(unforwarded.exitCode).not.toBe(0);
		expect(unforwarded.stdout).toBe("");

		await load(
			router,
			`table ip nat {
	chain prerouting {
		type nat hook prerouting priority dstnat; policy accept;
		iifname "eth0" tcp dport 8080 dnat to 10.2.0.3:9000
	}
}`,
		);
		l.frames.length = 0;
		expect((await connect(outside, "10.88.0.12", 8080)).stdout).toBe("hello-from-node3\n");
		const seen = tcpSeen(l);
		expect(seen.some((d) => d.port === 1 && d.dst === "10.88.0.12:8080" && d.info.startsWith("[S]"))).toBe(true);
		expect(
			seen.some(
				(d) =>
					d.port === 3 && /^10\.88\.0\.11:\d+$/.test(d.src) && d.dst === "10.2.0.3:9000" && d.info.startsWith("[S]"),
			),
		).toBe(true);
	});

	test("the router's connection tracking table lists the translated connection", async () => {
		const { outside, router, inside } = await natted();
		await load(router, MASQUERADE);
		await greet(outside, 9000);
		expect((await connect(inside, "10.88.0.11", 9000)).stdout).toBe("hello-from-node1\n");

		const table = await router.run("cat /proc/net/nf_conntrack");
		const entry = table
			.split("\n")
			.find((line) => line.includes("src=10.2.0.3 dst=10.88.0.11") && line.includes("dport=9000"));
		expect(entry).toMatch(
			/^ipv4 +2 tcp +6 \d+ \w+ src=10\.2\.0\.3 dst=10\.88\.0\.11 sport=(\d+) dport=9000 src=10\.88\.0\.11 dst=10\.88\.0\.12 sport=9000 dport=\d+ \[ASSURED\]/,
		);
	});
});

describe("iptables on a guest router", () => {
	test("masquerades and forwards a port through its nftables backend, with a stateful forward chain", async () => {
		const { outside, router, inside } = await natted();
		await router.run("apk add --quiet iptables");
		expect(await router.run("iptables -V")).toMatch(/^iptables v[\d.]+ \(nf_tables\)\n$/);
		await router.run(
			[
				"iptables -t nat -A POSTROUTING -o eth0 -j MASQUERADE",
				"iptables -t nat -A PREROUTING -i eth0 -p tcp --dport 8080 -j DNAT --to-destination 10.2.0.3:9000",
				"iptables -P FORWARD DROP",
				"iptables -A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT",
				"iptables -A FORWARD -i eth1 -o eth0 -j ACCEPT",
				"iptables -A FORWARD -i eth0 -o eth1 -p tcp --dport 9000 -m conntrack --ctstate NEW -j ACCEPT",
			].join(" && "),
		);
		expect(await router.run("iptables -t nat -S")).toBe(`-P PREROUTING ACCEPT
-P INPUT ACCEPT
-P OUTPUT ACCEPT
-P POSTROUTING ACCEPT
-A PREROUTING -i eth0 -p tcp -m tcp --dport 8080 -j DNAT --to-destination 10.2.0.3:9000
-A POSTROUTING -o eth0 -j MASQUERADE
`);

		await greet(outside, 9000);
		expect((await connect(inside, "10.88.0.11", 9000)).stdout).toBe("hello-from-node1\n");
		await greet(inside, 9000);
		expect((await connect(outside, "10.88.0.12", 8080)).stdout).toBe("hello-from-node3\n");
		// With the forward chain's policy drop, the replies of both connections came back by the conntrack rule.
		const replies = /-A FORWARD -m conntrack --ctstate RELATED,ESTABLISHED -c (\d+) \d+ -j ACCEPT/.exec(
			await router.run("iptables -S FORWARD -v"),
		);
		expect(Number(replies?.[1])).toBeGreaterThan(0);
	});
});
