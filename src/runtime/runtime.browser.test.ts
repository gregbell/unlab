// The whole runtime in a real browser: two real kernels in real workers on the
// switch, driven only by effects, observed only through runtime events, the
// capture log and the screens. Needs the mirrored image (npm run distros).
import "@wterm/dom/css";
import { afterAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { port0 } from "../../test/support/ports.ts";
import { createCaptureLog } from "../capture/index.ts";
import type { BootConfig, Effect, HostEntry, RuntimeEvent } from "../model/index.ts";
import { parseSessionId } from "../model/index.ts";
import { defaultAddress, macStr, nodeMac } from "../net/index.ts";
import { sweepDisks } from "./disk-stores.ts";
import type { DistroManifest } from "./image.ts";
import { createRuntime } from "./runtime.ts";
import { reclaimTemporaryDisks, reserveTemporaryDisks } from "./temporary-disks.ts";

const manifest: DistroManifest | null = await fetch("/distros/distros.json")
	.then((r) => (r.ok ? r.json() : null))
	.catch(() => null);
const alpine = manifest?.distros.find((d) => d.name === "alpine");
const haveImage = alpine ? (await fetch(`/distros/${alpine.file}`, { method: "HEAD" })).ok : false;

const HOSTS: HostEntry[] = [
	{ ip: "10.88.0.11", name: "node1" },
	{ ip: "10.88.0.12", name: "node2" },
];
const config = (n: number): BootConfig => ({
	identity: { n, name: `node${n}`, mac: macStr(nodeMac(n)) },
	spec: {
		image: "alpine",
		memMiB: 256,
		disks: { root: "4", extra: [] },
		gateway: true,
		nics: [{ net: "switch0", address: defaultAddress(n) }],
	},
	set: 0,
	hosts: HOSTS,
});

function lab(scope?: string) {
	if (!manifest) throw new Error("No mirrored images. Run: npm run distros alpine");
	const t0 = performance.now();
	const now = () => performance.now() - t0;
	const events: RuntimeEvent[] = [];
	const waiting = new Set<() => void>();
	const capture = createCaptureLog({ now, schedule: (fn) => requestAnimationFrame(fn) });
	const engine = createRuntime({
		scope,
		store: {
			dispatchRuntime(e) {
				events.push(e);
				for (const check of [...waiting]) check();
			},
		},
		capture,
		manifest,
		announce: () => {},
		now,
	});
	const until = (what: string, found: (e: RuntimeEvent) => boolean, ms = 90_000) =>
		new Promise<RuntimeEvent>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`no ${what} within ${ms} ms`)), ms);
			const check = () => {
				const e = events.find(found);
				if (!e) return;
				clearTimeout(timer);
				waiting.delete(check);
				resolve(e);
			};
			waiting.add(check);
			check();
		});
	const run = (...effects: Effect[]) => {
		for (const e of effects) engine.run(e);
	};
	return { engine, capture, events, until, run };
}

const hosts: HTMLElement[] = [];
function pane(): HTMLElement {
	const el = document.createElement("div");
	el.style.cssText = "width:720px;height:320px;";
	document.body.append(el);
	hosts.push(el);
	return el;
}

afterAll(() => {
	for (const el of hosts) el.remove();
});

describe.skipIf(!haveImage)("real kernels", () => {
	test("boot, exec with exit codes and marks, capture, a cut cable, a shell, and teardown", async () => {
		const { engine, capture, events, until, run } = lab();
		const never = new AbortController().signal;

		run(
			{ type: "screen/create", session: "node1:console" },
			{ type: "screen/create", session: "node2:console" },
			{ type: "port/attach", port: port0(1), machine: "node1", nic: 0 },
			{ type: "port/attach", port: port0(2), machine: "node2", nic: 0 },
			{ type: "vm/boot", machine: "node1", attempt: 1, config: config(1) },
			{ type: "vm/boot", machine: "node2", attempt: 1, config: config(2) },
			{ type: "hosts/publish", hosts: HOSTS },
		);
		const console1 = engine.screens.get("node1:console");
		if (!console1) throw new Error("no screen for node1:console");
		const el = pane();
		await console1.mount(el);

		await until("node1 ready", (e) => e.type === "vm/ready" && e.machine === "node1");
		await until("node2 ready", (e) => e.type === "vm/ready" && e.machine === "node2");
		// What the model does at ready: a reserved port goes live.
		run(
			{ type: "link/set", port: port0(1), machine: "node1", nic: 0, up: true, cause: "runtime" },
			{ type: "link/set", port: port0(2), machine: "node2", nic: 0, up: true, cause: "runtime" },
		);

		const firstPrompt = events.findIndex((e) => e.type === "session/shell" && e.session === "node1:console");
		const ready = events.findIndex((e) => e.type === "vm/ready" && e.machine === "node1");
		expect(firstPrompt).toBeGreaterThanOrEqual(0);
		expect(firstPrompt).toBeLessThan(ready);
		expect(console1.shell).toBe("prompt");
		expect(console1.readText()).toContain("Welcome to Alpine Linux");
		expect(console1.lastLines(1)).toBe("~ ⇒");

		const ping = await engine.exec.inject("node1:console", "ping -c 2 -W 2 node2", "bar", never);
		expect(ping.exitCode).toBe(0);
		expect(ping.output).toMatch(/PING node2 \(10\.88\.0\.12\)/);
		expect(ping.output).toMatch(/2 packets transmitted, 2 (packets )?received/);
		expect(ping.output).not.toContain("ping -c 2");
		expect(ping.lastLine).toMatch(/^round-trip/);
		expect(ping.ms).toBeGreaterThan(0);
		expect(capture.tail(200)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "frame",
					proto: "ICMP",
					from: { kind: "machine", n: 1, name: "node1" },
					to: { kind: "machine", n: 2, name: "node2" },
				}),
			]),
		);
		expect(engine.reads.macTable("switch0").map((e) => [e.mac, e.port])).toEqual(
			expect.arrayContaining([
				[macStr(nodeMac(1)), 1],
				[macStr(nodeMac(2)), 2],
			]),
		);

		const failed = await engine.exec.inject("node1:console", "false", "agent", never);
		expect(failed).toMatchObject({ exitCode: 1, output: "", lastLine: "" });

		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		expect(console1.marks().map((m) => m.source)).toEqual(["bar", "agent"]);
		expect(el.textContent).toContain("2 packets transmitted");

		run({ type: "link/set", port: port0(2), machine: "node2", nic: 0, up: false, cause: "bar" });
		const cut = await engine.exec.inject("node1:console", "ping -c 1 -W 1 node2", "bar", never);
		expect(cut.exitCode).toBe(1);
		expect(capture.tail(200)).toContainEqual(
			expect.objectContaining({ kind: "link", port: 2, up: false, cause: "Cable to node2 cut by you." }),
		);

		run({ type: "screen/create", session: "node1:sh1" }, { type: "pty/open", session: "node1:sh1" });
		const shell = engine.screens.get("node1:sh1");
		const shellPane = pane();
		await shell?.mount(shellPane);
		await until("node1:sh1 opened", (e) => e.type === "session/opened" && e.session === "node1:sh1");
		await until("node1:sh1 prompt", (e) => e.type === "session/shell" && e.session === "node1:sh1");
		const sum = await engine.exec.inject("node1:sh1", "echo unlab-$((40+2))", "bar", never);
		expect(sum).toMatchObject({ exitCode: 0, output: "unlab-42", lastLine: "unlab-42" });

		const wide = `echo ${"w".repeat(150)}; echo done`;
		const wrapped = await engine.exec.inject("node1:console", wide, "agent", never);
		expect(wrapped).toMatchObject({ exitCode: 0, output: `${"w".repeat(150)}\ndone` });

		// A resize keeps what the terminal holds: at a prompt, and while a command runs.
		const settled = () => new Promise((resolve) => setTimeout(resolve, 500));
		const prompts = () =>
			console1
				.readText()
				.split("\n")
				.filter((line) => line.startsWith("~ ⇒")).length;
		const before = prompts();
		for (const size of ["width:600px;height:320px;", "width:720px;height:220px;", "width:720px;height:320px;"]) {
			el.style.cssText = size;
			await settled();
			expect(console1.lastLines(1)).toBe("~ ⇒");
			expect(prompts()).toBe(before);
		}
		const slow = engine.exec.inject("node1:console", "echo early; sleep 2; echo late", "agent", never);
		await new Promise((resolve) => setTimeout(resolve, 500));
		el.style.cssText = "width:600px;height:220px;";
		expect(await slow).toMatchObject({ exitCode: 0, output: "early\nlate" });

		const busy = engine.exec.inject("node1:sh1", "sleep 30", "bar", never);
		await expect(engine.exec.inject("node1:sh1", "ls", "bar", never)).rejects.toThrow(
			"node1:sh1 is running a program, so wait until it ends.",
		);

		const stopAsked = performance.now();
		run(
			{ type: "vm/stop", machine: "node1", attempt: 1, how: "drop" },
			{ type: "vm/stop", machine: "node2", attempt: 1, how: "drop" },
		);
		await expect(busy).rejects.toThrow("node1:sh1 closed before the command returned.");
		await until("node1 stopped", (e) => e.type === "vm/stopped" && e.machine === "node1", 5_000);
		await until("node2 stopped", (e) => e.type === "vm/stopped" && e.machine === "node2", 5_000);
		expect(performance.now() - stopAsked).toBeGreaterThanOrEqual(240);

		engine.dispose();
		expect([el.childElementCount, shellPane.childElementCount]).toEqual([0, 0]);
	});
});

test.skipIf(!manifest?.distros.some((d) => d.name === "debian"))(
	"Debian Notebook console retains state before and after mount",
	async () => {
		const { engine, run, until } = lab();
		const boot = config(1);
		const address = parseSessionId("client:console");
		const second = parseSessionId("client:sh1")?.session;
		if (!address || !second) throw new Error("invalid sessions");
		const { machine, session } = address;
		run({ type: "clock", hz: 10 });
		try {
			run(
				{ type: "screen/create", session },
				{ type: "port/attach", port: port0(1), machine, nic: 0 },
				{
					type: "vm/boot",
					machine,
					attempt: 1,
					config: {
						...boot,
						set: 99,
						identity: { ...boot.identity, name: machine },
						spec: { ...boot.spec, image: "debian" },
						hosts: [{ name: machine, ip: "10.88.0.11" }],
					},
				},
			);
			await until("client ready", (e) => e.type === "vm/ready");
			for (const id of [session, second] as const) {
				if (id !== session) {
					run({ type: "screen/create", session: id }, { type: "pty/open", session: id });
					await until("second prompt", (e) => e.type === "session/shell" && e.session === id && e.shell === "prompt");
				}
				const screen = engine.screens.get(id);
				if (!screen) throw Error("missing screen");
				let raw = "";
				const cell = async (body: string, status = 0) => {
					raw = "";
					const result = await engine.block({
						session: id,
						body,
						language: "bash",
						signal: AbortSignal.timeout(15000),
						stream: (t) => {
							raw = t;
						},
					});
					expect(result.exitCode).toBe(status);
					expect(result.interpreter).toBe("bash");
					return result.output;
				};
				const identity = await cell('echo "$BASH_VERSION pid=$$ peer=$peer"; peer=server\nf(){ echo ok; }\ncd /tmp');
				expect(identity).toMatch(/^\d+\.\S+ pid=\d+ peer=$/);
				expect(await cell('echo "$peer"; f; pwd; false', 1)).toContain("server\nok\n/tmp");
				expect(await cell("for i in a b; do\n echo \"$i\"\ndone\ncat <<'EOF'\n$peer\nEOF")).toContain("a\nb\n$peer");
				const host = pane();
				await screen.mount(host);
				screen.setFocused(true);
				raw = "";
				await userEvent.keyboard("peer=router{Enter}");
				await expect.poll(() => screen.readText()).toContain("peer=router");
				await expect.poll(() => screen.shell, { timeout: 5000 }).toBe("prompt");
				screen.setVisible(false);
				expect(await cell('echo "$peer"')).toContain("router");
				screen.setVisible(true);
				screen.setFocused(true);
				const reading = cell('echo waiting; read answer\necho "received=$answer"');
				await expect.poll(() => raw, { timeout: 5000 }).toContain("waiting");
				await expect(cell("echo conflict")).rejects.toThrow("running");
				await userEvent.keyboard("keyboard{Enter}");
				expect(await reading).toContain("received=keyboard");
				await expect.poll(() => screen.shell, { timeout: 5000 }).toBe("prompt");
				expect(await cell('echo "$BASH_VERSION pid=$$ peer=$peer"')).toEqual(identity?.replace("peer=", "peer=router"));
				const interrupt = new AbortController();
				raw = "";
				const task = engine.block({
					session: id,
					body: "sh -c 'echo started; exec sleep 60'",
					language: "bash",
					signal: interrupt.signal,
					stream: (t) => {
						raw = t;
					},
				});
				await expect.poll(() => raw, { timeout: 5000 }).toContain("started");
				interrupt.abort(new Error("Interrupted"));
				const interrupted = await task;
				expect(interrupted.exitCode).toBe(130);
				expect(interrupted.output).toContain("started");
				await expect.poll(() => screen.shell, { timeout: 5000 }).toBe("prompt");
				expect(await cell("echo recovered")).toBe("recovered");

				const ignored = new AbortController();
				raw = "";
				let settled = false;
				const stubborn = engine.block({
					session: id,
					body: "(trap '' INT; echo started; sleep 2; echo finished)",
					language: "bash",
					signal: ignored.signal,
					stream: (t) => {
						raw = t;
					},
				});
				void stubborn.finally(() => {
					settled = true;
				});
				await expect.poll(() => raw, { timeout: 5000 }).toContain("started");
				ignored.abort();
				await new Promise((resolve) => setTimeout(resolve, 500));
				expect(settled).toBe(false);
				const finished = await stubborn;
				expect(finished.exitCode).toBe(0);
				expect(finished.output).toContain("finished");

				const early = new AbortController();
				const unsent = engine.block({ session: id, body: "echo unsent", language: "bash", signal: early.signal });
				early.abort(new Error("Cancelled"));
				await expect(unsent).rejects.toThrow("Cancelled");
				expect(await cell("echo recovered")).toBe("recovered");
				expect(screen.readText()).not.toContain("unsent");
				expect(await cell("ls -a /tmp")).not.toContain(".unlab-");
			}
		} finally {
			engine.dispose();
		}
	},
	120000,
);

test.skipIf(!haveImage)(
	"desktop and two temporary labs isolate identical machine names",
	async () => {
		const open = async (temporary: boolean) => {
			const owner = temporary ? await reserveTemporaryDisks() : undefined;
			const { engine, run, until } = lab(owner?.id);
			const close = async () => {
				await engine.shutdown();
				await owner?.dispose();
			};
			try {
				run(
					{ type: "screen/create", session: "node1:console" },
					{ type: "port/attach", port: port0(1), machine: "node1", nic: 0 },
					{ type: "vm/boot", machine: "node1", attempt: 1, config: config(1) },
				);
				await until("boot", (e) => e.type === "vm/ready");
				const check = async (line: string) =>
					(await engine.exec.inject("node1:console", line, "bar", AbortSignal.timeout(10000))).exitCode;
				return { owner, check, close, engine };
			} catch (error) {
				await close();
				throw error;
			}
		};
		const labs = [];
		try {
			for (const name of ["desktop", "working", "verify"]) {
				const current = await open(name !== "desktop");
				labs.push(current);
				expect(await current.check(`echo ${name} > ~/identity`)).toBe(0);
			}
			const [desktop, working, verify] = labs;
			expect(() => working.engine.link(null)).toThrow("CLI");
			await reclaimTemporaryDisks();
			await sweepDisks(() => false);
			const names = await indexedDB.databases();
			for (const current of [working, verify])
				expect(names.some((db) => db.name?.includes(String(current.owner?.id)))).toBe(true);
			await working.close();
			await working.close();
			expect((await indexedDB.databases()).some((db) => db.name?.includes(String(working.owner?.id)))).toBe(false);
			const fresh = await open(true);
			labs.push(fresh);
			expect(await fresh.check("test ! -e ~/identity")).toBe(0);
			expect(await desktop.check('test "$(cat ~/identity)" = desktop')).toBe(0);
			expect(await verify.check('test "$(cat ~/identity)" = verify')).toBe(0);
		} finally {
			await Promise.all(labs.map((l) => l.close()));
		}
	},
	120000,
);

test("failed temporary startup leaves no owner or disk and sweeping skips active owners", async () => {
	const owner = await reserveTemporaryDisks();
	const name = `kwdisk:nb.${owner.id}.unlab-node1-v1`;
	try {
		await new Promise<void>((resolve, reject) => {
			const request = indexedDB.open(name);
			request.onsuccess = () => {
				request.result.close();
				resolve();
			};
			request.onerror = () => reject(request.error);
		});
		await sweepDisks(() => true);
		await reclaimTemporaryDisks();
		expect((await indexedDB.databases()).some((db) => db.name === name)).toBe(true);
		if (!manifest) throw new Error("Missing manifest");
		const failed = lab(owner.id);
		try {
			failed.run(
				{ type: "screen/create", session: "node1:console" },
				{
					type: "vm/boot",
					machine: "node1",
					attempt: 1,
					config: { ...config(1), spec: { ...config(1).spec, image: "missing" } },
				},
			);
			await failed.until("boot failure", (e) => e.type === "vm/failed", 10000);
		} finally {
			await failed.engine.shutdown();
		}
	} finally {
		await owner.dispose();
	}
	expect((await indexedDB.databases()).some((db) => db.name === name)).toBe(false);
	expect((await navigator.locks.query()).held?.some((lock) => lock.name?.includes(owner.id))).toBe(false);
});

test("disposing temporary disks finishes once a connection still open closes", async () => {
	const owner = await reserveTemporaryDisks();
	const name = `kwdisk:nb.${owner.id}.unlab-node1-v1`;
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(name);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	let outcome = "pending";
	const disposed = owner.dispose().then(
		() => {
			outcome = "disposed";
		},
		(error: Error) => {
			outcome = `failed: ${error.message}`;
		},
	);
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(outcome).toBe("pending");
	db.close();
	await disposed;
	expect(outcome).toBe("disposed");
	expect((await indexedDB.databases()).some((d) => d.name === name)).toBe(false);
});
