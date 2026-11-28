// A bridge between network namespaces, and one Kubernetes node (k3s) started by guest commands, on real kernels.
// The node downloads k3s and images, so it runs only with UNLAB_K3S=1; UNLAB_K3S_MEMORY and UNLAB_K3S_CPUS size the machine,
// and --silent=false shows how long it took to be Ready.
import { CowDisk, createKernel, directBackend, type KernelInstance, ZeroBase } from "unkernel/node";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { execAsRoot } from "../../src/runtime/guest.ts";
import { imagePath, kernelPath } from "../support/images.ts";

const K3S = "v1.37.2+k3s1";
const MEMORY_MIB = Number(process.env.UNLAB_K3S_MEMORY ?? 1024);
const CPUS = Number(process.env.UNLAB_K3S_CPUS ?? 2);
const READY_S = 1200;
const TIMEOUT_MS = (READY_S + 120) * 1000;

function runner(vm: () => KernelInstance) {
	return async (script: string): Promise<string> => {
		const { exitCode, stdout, stderr } = await execAsRoot(vm(), `set -e\n${script}`);
		expect(exitCode, `${script}\n${stdout}${stderr}`).toBe(0);
		return stdout.trim();
	};
}

describe("a bridge", () => {
	let vm: KernelInstance;
	const run = runner(() => vm);
	beforeAll(async () => {
		vm = await createKernel({ kernel: kernelPath(), distro: imagePath("lab"), memoryMiB: 256, log: () => {} });
	});
	afterAll(() => vm.stop());

	test("joins two network namespaces by veth pairs, and they ping", async () => {
		await run(`ip link add br0 type bridge && ip link set br0 up
for n in 1 2; do
	ip netns add ns$n
	ip link add veth$n type veth peer name eth0 netns ns$n
	ip link set veth$n master br0 up
	ip -n ns$n addr add 10.0.0.$n/24 dev eth0
	ip -n ns$n link set eth0 up
done`);
		expect(await run("ip netns exec ns1 ping -c 2 -W 2 10.0.0.2")).toContain("2 packets received");
		expect(await run("ls /sys/class/net/br0/brif")).toBe("veth1\nveth2");
	});
});

describe.runIf(process.env.UNLAB_K3S === "1")("one Kubernetes node", () => {
	let vm: KernelInstance;
	const run = runner(() => vm);
	const kubectl = (args: string) => run(`k3s kubectl ${args}`);
	beforeAll(async () => {
		vm = await createKernel({
			kernel: kernelPath(),
			distro: imagePath("lab"),
			net: directBackend(),
			disks: [new CowDisk(new ZeroBase(8 * 2 ** 30))],
			memoryMiB: MEMORY_MIB,
			// A Kubernetes node has two CPUs: k3s needs the cgroup cpuset controller, which only the multi-CPU kernel has.
			cpus: CPUS,
			log: () => {},
		});
		await run(`/usr/lib/kw/net wait
mkfs.ext4 -q /dev/wdb && mkdir -p /var/lib/rancher && mount /dev/wdb /var/lib/rancher
curl -sSfL -o /usr/local/bin/k3s https://github.com/k3s-io/k3s/releases/download/${encodeURIComponent(K3S)}/k3s-arm64
chmod +x /usr/local/bin/k3s`);
	});
	afterAll(() => vm?.stop());

	test(
		"starts a server with kube-proxy and flannel's host-gw, and the node reports Ready",
		async () => {
			const started = performance.now();
			// With no rules to go by, k3s's own iptables picks its legacy backend, which this kernel lacks. Whichever k3s
			// command runs first picks, kubectl too.
			await run(`export IPTABLES_MODE=nft
setsid k3s server --flannel-backend=host-gw --disable-network-policy \
--disable=traefik,servicelb,metrics-server,local-storage > /var/log/k3s.log 2>&1 < /dev/null &
server=$!
deadline=$(( $(date +%s) + ${READY_S} ))
while [ $(date +%s) -lt $deadline ] && kill -0 $server 2>/dev/null; do
	[ "$(k3s kubectl get node -o 'jsonpath={.items[0].status.conditions[?(@.type=="Ready")].status}' 2>/dev/null)" = True ] && exit 0
	sleep 1
done
tail -50 /var/log/k3s.log; exit 1`);
			console.log(
				`k3s ${K3S}, ${MEMORY_MIB} MiB, ${CPUS} CPUs: Ready ${((performance.now() - started) / 1000).toFixed(0)} s after launch`,
			);
			expect(await run("grep -c 'Running kube-proxy' /var/log/k3s.log")).toBe("1");
			expect(await run("cat /var/lib/rancher/k3s/agent/etc/flannel/net-conf.json")).toContain('"Type": "host-gw"');
		},
		TIMEOUT_MS,
	);

	test(
		"a pod runs with its own address, and the memory limit set on it is enforced",
		async () => {
			// The node can be Ready before the namespace has its service account, which a pod needs.
			await run(`timeout 300 sh -c 'until k3s kubectl get serviceaccount default; do sleep 1; done' > /dev/null 2>&1`);
			await kubectl(`apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: { name: web, labels: { app: web } }
spec:
  containers:
    - name: web
      image: busybox:1.37
      command: [sh, -c, "echo hello-from-pod > /tmp/index.html && exec httpd -f -p 8080 -h /tmp"]
      resources: { limits: { memory: 32Mi } }
EOF`);
			await kubectl(`wait --for=condition=Ready pod/web --timeout=${READY_S}s`);
			const podIp = await kubectl("get pod web -o jsonpath={.status.podIP}");
			expect(podIp).toMatch(/^10\.42\.0\.\d+$/);
			expect(await run(`wget -qO- http://${podIp}:8080/index.html`)).toBe("hello-from-pod");

			expect(await kubectl("exec web -- cat /sys/fs/cgroup/memory.max")).toBe(String(32 * 2 ** 20));
			// 137: killed by SIGKILL. The kubelet has the kernel kill a container whole, so web goes with dd, and starts again.
			expect(
				await run("k3s kubectl exec web -- dd if=/dev/zero of=/dev/null bs=64M count=1 2>/dev/null || echo $?"),
			).toBe("137");
			await kubectl(
				"wait --for=jsonpath='{.status.containerStatuses[0].lastState.terminated.reason}'=OOMKilled pod/web --timeout=120s",
			);
			expect(await kubectl("get pod web -o jsonpath={.status.containerStatuses[0].restartCount}")).toBe("1");
			await kubectl(`wait --for=condition=Ready pod/web --timeout=${READY_S}s`);
		},
		TIMEOUT_MS,
	);

	test(
		"a service's cluster address answers from the node, and from another pod by the service's name",
		async () => {
			await kubectl("expose pod web --port 80 --target-port 8080");
			const clusterIp = await kubectl("get service web -o jsonpath={.spec.clusterIP}");
			expect(clusterIp).toMatch(/^10\.43\.\d+\.\d+$/);
			expect(await run(`wget -qO- http://${clusterIp}/index.html`)).toBe("hello-from-pod");

			await kubectl("run client --image=busybox:1.37 --restart=Never --command -- sleep 3600");
			await kubectl(`wait --for=condition=Ready pod/client --timeout=${READY_S}s`);
			expect(await kubectl("exec client -- wget -T 10 -qO- http://web.default.svc.cluster.local/index.html")).toBe(
				"hello-from-pod",
			);
		},
		TIMEOUT_MS,
	);
});
