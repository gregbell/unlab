// A host firewall and a filtering router, made with nftables in the guests, on real kernels.
import { afterEach, describe, expect, test } from "vitest";
import { decode } from "../../src/net/index.ts";
import { bootLab, type MachineSetup, type TestLab, type TestMachine } from "./lab.ts";

const MEGABYTES = 8;

const running: TestLab[] = [];
async function lab(...setups: MachineSetup[]): Promise<TestLab> {
	const booted = await bootLab(setups);
	running.push(booted);
	return booted;
}
afterEach(async () => {
	await Promise.all(running.splice(0).map((l) => l.stop()));
});

async function withNft(machine: TestMachine): Promise<void> {
	await machine.run("/usr/lib/kw/net wait; apk add --quiet nftables");
}

async function load(machine: TestMachine, ruleset: string): Promise<void> {
	await machine.run(`cat > /etc/firewall.nft <<'EOF'\n${ruleset}\nEOF\nnft -f /etc/firewall.nft`);
}

async function listening(machine: TestMachine, port: number): Promise<void> {
	await machine.run(
		`for i in $(seq 50); do grep -qi ":${port.toString(16)} .* 0A " /proc/net/tcp && exit 0; sleep 0.1; done; exit 1`,
	);
}

/** Has `server` answer one connection to `port` with a greeting, and returns once it listens. */
async function greet(server: TestMachine, port: number): Promise<void> {
	// nc's -w would also give up on accepting, so `timeout` bounds the wait instead.
	void server.exec(`echo hello-from-${server.name} | timeout 60 nc -l -p ${port}`);
	await listening(server, port);
}

/** What `client` reads from `address`:`port` within a few seconds, and whether it connected. */
const connect = (client: TestMachine, address: string, port: number) =>
	client.exec(`timeout 10 nc -w 4 ${address} ${port} < /dev/null`);

const received = (out: string): string | undefined => /(\d+) packets received/.exec(out)?.[1];

/** The TCP frames of the capture, as its window shows them. */
const tcpSeen = (l: TestLab) =>
	l.frames.map((e) => ({ port: e.from, ...decode(e.frame) })).filter((d) => d.proto === "TCP");

describe("nftables in a guest", () => {
	test("loads a ruleset with input, forward and output chains and lists it back", async () => {
		const l = await lab({ n: 1, ports: [1], gateway: true });
		const [machine] = l.machines;
		await withNft(machine);
		await load(
			machine,
			`table ip filter {
	chain input {
		type filter hook input priority 0; policy accept;
		tcp dport 22 accept
	}
	chain forward {
		type filter hook forward priority 0; policy drop;
		ct state established,related accept
	}
	chain output {
		type filter hook output priority 0; policy accept;
		udp dport 53 accept
	}
}`,
		);
		expect(await machine.run("nft list ruleset")).toBe(`table ip filter {
	chain input {
		type filter hook input priority filter; policy accept;
		tcp dport 22 accept
	}

	chain forward {
		type filter hook forward priority filter; policy drop;
		ct state established,related accept
	}

	chain output {
		type filter hook output priority filter; policy accept;
		udp dport 53 accept
	}
}
`);
	});

	test("drops a connection to one TCP port and still answers a ping", async () => {
		const l = await lab({ n: 1, ports: [1] }, { n: 2, ports: [2], gateway: true });
		const [client, server] = l.machines;
		await withNft(server);
		await load(
			server,
			`table ip filter {
	chain input {
		type filter hook input priority 0; policy accept;
		tcp dport 8080 drop
	}
}`,
		);
		await greet(server, 8080);

		l.frames.length = 0;
		const refused = await connect(client, "10.88.0.12", 8080);
		expect(refused.exitCode).not.toBe(0);
		expect(refused.stdout).toBe("");
		expect(received(await client.run("ping -c 2 -W 2 10.88.0.12"))).toBe("2");
		const dropped = tcpSeen(l);
		expect(
			dropped.filter((d) => d.port === 1 && d.dst === "10.88.0.12:8080" && d.info.startsWith("[S]")).length,
		).toBeGreaterThan(0);
		expect(dropped.filter((d) => d.src === "10.88.0.12:8080")).toEqual([]);

		// The listener was there all along: without the rule, it answers.
		await server.run("nft flush ruleset");
		l.frames.length = 0;
		expect((await connect(client, "10.88.0.12", 8080)).stdout).toBe("hello-from-node2\n");
		expect(tcpSeen(l).some((d) => d.port === 2 && d.src === "10.88.0.12:8080" && d.info.startsWith("[S.]"))).toBe(true);
	});

	test("with a stateful ruleset, lets in replies to its own connections and refuses new ones", async () => {
		const l = await lab({ n: 1, ports: [1] }, { n: 2, ports: [2], gateway: true });
		const [outside, host] = l.machines;
		await withNft(host);
		await load(
			host,
			`table ip filter {
	chain input {
		type filter hook input priority 0; policy drop;
		ct state established,related accept
		iif "lo" accept
	}
}`,
		);

		await greet(outside, 9000);
		expect((await connect(host, "10.88.0.11", 9000)).stdout).toBe("hello-from-node1\n");
		expect(received(await host.run("ping -c 2 -W 2 10.88.0.11"))).toBe("2");

		await greet(host, 8080);
		const refused = await connect(outside, "10.88.0.12", 8080);
		expect(refused.exitCode).not.toBe(0);
		expect(refused.stdout).toBe("");
		expect((await outside.exec("ping -c 2 -W 1 10.88.0.12")).exitCode).not.toBe(0);
		await host.run("nft flush ruleset");
		expect((await connect(outside, "10.88.0.12", 8080)).stdout).toBe("hello-from-node2\n");
	});

	test("counts the packets a rule matched", async () => {
		const l = await lab({ n: 1, ports: [1] }, { n: 2, ports: [2], gateway: true });
		const [pinger, host] = l.machines;
		await withNft(host);
		await load(
			host,
			`table ip filter {
	chain input {
		type filter hook input priority 0; policy accept;
		ip saddr 10.88.0.11 icmp type echo-request counter
	}
}`,
		);
		expect(await host.run("nft list chain ip filter input")).toContain("counter packets 0 bytes 0");
		expect(received(await pinger.run("ping -c 3 -W 2 10.88.0.12"))).toBe("3");
		// An echo request of ping's 56 bytes is 84 bytes of IP.
		expect(await host.run("nft list chain ip filter input")).toContain(
			"ip saddr 10.88.0.11 icmp type echo-request counter packets 3 bytes 252",
		);
	});
});

/** node1 and node3 in different subnets, with node2 forwarding from its eth0 to its eth1. */
async function routed(): Promise<{ lab: TestLab; left: TestMachine; router: TestMachine; right: TestMachine }> {
	const l = await lab(
		{ n: 1, ports: [1], gateway: true },
		{ n: 2, ports: [2, 3], gateway: true },
		{ n: 3, ports: [4], gateway: true },
	);
	const [left, router, right] = l.machines;
	await router.run("ip addr add 10.2.0.1/24 dev eth1 && sysctl -w net.ipv4.ip_forward=1");
	await left.run("ip route add 10.2.0.0/24 via 10.88.0.12");
	await right.run(
		"ip addr del 10.88.0.13/24 dev eth0; ip addr add 10.2.0.3/24 dev eth0 && ip route add 10.88.0.0/24 via 10.2.0.1",
	);
	return { lab: l, left, router, right };
}

const FAULTS = /\b(BUG|Oops|WARNING|panic)\b|call trace|stack (overflow|is corrupted|guard)/i;

describe("a filtering router with a stateful ruleset", () => {
	test("carries 8 MB whole for a connection from inside, refuses one from outside, and the kernel logs no fault", async () => {
		const { left, router, right } = await routed();
		await withNft(router);
		await load(
			router,
			`table ip filter {
	chain forward {
		type filter hook forward priority 0; policy drop;
		ct state established,related counter accept
		iifname "eth0" oifname "eth1" ct state new accept
	}
}`,
		);

		const file = "/tmp/sent";
		const sent = await right.run(`head -c ${MEGABYTES * 1_000_000} /dev/urandom > ${file} && sha256sum < ${file}`);
		const serving = right.run(`timeout 120 nc -l -p 9001 < ${file}; true`);
		await listening(right, 9001);
		const got = await left.run(`timeout 120 nc 10.2.0.3 9001 < /dev/null > ${file}.got; sha256sum < ${file}.got`);
		await serving;
		expect(got).toBe(sent);
		const forwarded = /ct state established,related counter packets (\d+)/.exec(await router.run("nft list ruleset"));
		expect(Number(forwarded?.[1])).toBeGreaterThan((MEGABYTES * 1_000_000) / 1500);

		await greet(left, 9002);
		const refused = await connect(right, "10.88.0.11", 9002);
		expect(refused.exitCode).not.toBe(0);
		expect(refused.stdout).toBe("");

		for (const machine of [router, left, right]) {
			const faults = (await machine.run("dmesg")).split("\n").filter((line) => FAULTS.test(line));
			expect(faults, machine.name).toEqual([]);
		}
	});
});
