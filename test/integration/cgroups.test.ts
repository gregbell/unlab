// Memory, CPU and cpuset limits made with cgroup v2 in a guest, on real kernels.
import { createKernel, type KernelInstance } from "unkernel/node";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { execAsRoot } from "../../src/runtime/guest.ts";
import { imagePath, kernelPath } from "../support/images.ts";

const CGROUP = "/sys/fs/cgroup";

const boot = (cpus: number) =>
	createKernel({ kernel: kernelPath(), distro: imagePath("alpine"), cpus, memoryMiB: 256, log: () => {} });

function runner(vm: () => KernelInstance) {
	return async (script: string): Promise<string> => {
		const { exitCode, stdout, stderr } = await execAsRoot(vm(), `set -e\n${script}`);
		expect(exitCode, `${script}\n${stdout}${stderr}`).toBe(0);
		return stdout.trim();
	};
}

/** Makes a group under the root with the controllers in it, and returns its directory. */
const group = (name: string) =>
	`echo '+cpu +memory' > ${CGROUP}/cgroup.subtree_control; mkdir -p ${CGROUP}/${name}; echo ${CGROUP}/${name}`;

/** Runs the rest of the line in the group whose directory is $g. */
const inGroup = `sh -c 'echo $$ > "$0/cgroup.procs"; exec "$@"' "$g"`;

describe("one CPU", () => {
	let vm: KernelInstance;
	const run = runner(() => vm);
	beforeAll(async () => {
		vm = await boot(1);
	});
	afterAll(() => vm.stop());

	test("cgroup v2 offers the memory and CPU controllers beside pids", async () => {
		expect(await run(`cat ${CGROUP}/cgroup.controllers`)).toBe("cpu memory pids");
	});

	test("a process past its group's memory limit is killed, and the group's events count it", async () => {
		const g = await run(group("hog"));
		await run(`echo 16M > ${g}/memory.max`);
		// dd's buffer is bs bytes, all of it written by each read. 137: killed by SIGKILL.
		expect(await run(`g=${g}; ${inGroup} dd if=/dev/zero of=/dev/null bs=64M count=1 2>/dev/null || echo $?`)).toBe(
			"137",
		);
		expect(await run(`grep oom_kill ${g}/memory.events`)).toBe("oom_kill 1");

		expect(await run(`g=${g}; ${inGroup} dd if=/dev/zero of=/dev/null bs=4M count=1 2>&1`)).toContain("1+0 records in");
		expect(await run(`grep oom_kill ${g}/memory.events`)).toBe("oom_kill 1");
	});

	/** The share of one CPU that a busy loop in $g has had over a few seconds. */
	const busyShare = (g: string) =>
		run(`g=${g}
${inGroup} sh -c 'while :; do :; done' & loop=$!
sleep 1
u0=$(awk '/^usage_usec/ { print $2 }' $g/cpu.stat); t0=$(cut -d' ' -f1 /proc/uptime)
sleep 5
u1=$(awk '/^usage_usec/ { print $2 }' $g/cpu.stat); t1=$(cut -d' ' -f1 /proc/uptime)
kill $loop
awk -v u="$((u1 - u0))" -v t0="$t0" -v t1="$t1" 'BEGIN { printf "%.3f", u / ((t1 - t0) * 1e6) }'`).then(Number);

	test("a busy process in a group with a CPU limit is held within 20% of that share", async () => {
		const limited = await run(group("limited"));
		await run(`echo '20000 100000' > ${limited}/cpu.max`);
		const share = await busyShare(limited);
		expect(share).toBeGreaterThan(0.2 * 0.8);
		expect(share).toBeLessThan(0.2 * 1.2);

		// Without the limit, the same loop has most of the CPU.
		expect(await busyShare(await run(group("free")))).toBeGreaterThan(0.8);
	});
});

describe("two CPUs", () => {
	let vm: KernelInstance;
	const run = runner(() => vm);
	beforeAll(async () => {
		vm = await boot(2);
	});
	afterAll(() => vm.stop());

	test("cgroup v2 offers the cpuset controller too, and a group's cpuset holds its processes", async () => {
		expect(await run("nproc")).toBe("2");
		expect(await run(`cat ${CGROUP}/cgroup.controllers`)).toBe("cpuset cpu memory pids");
		await run(
			`echo +cpuset > ${CGROUP}/cgroup.subtree_control; mkdir ${CGROUP}/pinned; echo 1 > ${CGROUP}/pinned/cpuset.cpus`,
		);
		expect(await run(`cat ${CGROUP}/pinned/cpuset.cpus.effective`)).toBe("1");
		expect(await run(`g=${CGROUP}/pinned; ${inGroup} grep Cpus_allowed_list /proc/self/status`)).toMatch(
			/^Cpus_allowed_list:\s+1$/,
		);
	});
});
