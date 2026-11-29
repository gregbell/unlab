// A Kubernetes cluster (k3s) of a server and two agents on one lab switch, with flannel's VXLAN as k3s ships it, on real
// kernels. Each node downloads k3s and images through its own gateway, so it runs only with UNLAB_K3S=1. UNLAB_K3S_MEMORY
// sizes the server and UNLAB_K3S_AGENT_MEMORY each agent, and --silent=false shows how long each took to be Ready.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { PortNo } from "../../src/model/types.ts";
import { bootLab, type MachineSetup, type TestLab, type TestMachine } from "./lab.ts";

const K3S = "v1.37.2+k3s1";
const SERVER_MIB = Number(process.env.UNLAB_K3S_MEMORY ?? 1024);
const AGENT_MIB = Number(process.env.UNLAB_K3S_AGENT_MEMORY ?? 512);
const READY_S = 1200;
const TIMEOUT_MS = (READY_S + 120) * 1000;
const TOKEN = "unlab-cluster-test";

// eth0 reaches the internet through a gateway of its own and is on no switch; eth1 is on the switch as 10.88.0.1<n>.
// flannel takes the first address of the NIC it is on as its own, and left to itself it is on eth0, the default route's,
// whose first address is the gateway's lease, the same on every machine.
// A Kubernetes node has two CPUs: k3s needs the cgroup cpuset controller, which only the multi-CPU kernel has.
const node = (n: PortNo, memoryMiB: number): MachineSetup => ({
	n,
	ports: [null, n],
	addr: [null, `10.88.0.1${n}/24`],
	distro: "lab",
	gateway: true,
	memoryMiB,
	cpus: 2,
	diskGiB: 8,
});

const webPod = (on: string) => `apiVersion: v1
kind: Pod
metadata: { name: web-${on}, labels: { app: web } }
spec:
  nodeName: ${on}
  containers:
    - name: web
      image: busybox:1.37
      command: [sh, -c, "echo hello-from-${on} > /tmp/index.html && exec httpd -f -p 8080 -h /tmp"]
`;

describe.runIf(process.env.UNLAB_K3S === "1")("a Kubernetes cluster across a lab switch", () => {
	let lab: TestLab;
	let server: TestMachine;
	let agents: TestMachine[];
	// With no rules to go by, k3s's own iptables picks its legacy backend, which this kernel lacks.
	const kubectl = async (args: string) => (await server.run(`IPTABLES_MODE=nft k3s kubectl ${args}`)).trim();

	/**
	 * Starts k3s on the machine and returns the seconds until its node is Ready, by the node's own credentials. Throws
	 * with the log if k3s exits first or the time runs out.
	 */
	async function start(machine: TestMachine, args: string, kubeconfig: string): Promise<number> {
		const started = performance.now();
		await machine.run(`export IPTABLES_MODE=nft
setsid k3s ${args} > /var/log/k3s.log 2>&1 < /dev/null &
k3s=$!
deadline=$(( $(date +%s) + ${READY_S} ))
while [ $(date +%s) -lt $deadline ] && kill -0 $k3s 2>/dev/null; do
	[ "$(k3s kubectl --kubeconfig ${kubeconfig} get node ${machine.name} -o 'jsonpath={.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null)" = True ] && exit 0
	sleep 1
done
tail -50 /var/log/k3s.log; exit 1`);
		return (performance.now() - started) / 1000;
	}

	beforeAll(async () => {
		lab = await bootLab([node(1, SERVER_MIB), node(2, AGENT_MIB), node(3, AGENT_MIB)]);
		[server, ...agents] = lab.machines;
		await Promise.all(
			lab.machines.map((m) =>
				m.run(`set -e
mkfs.ext4 -q /dev/wdb && mkdir -p /var/lib/rancher && mount /dev/wdb /var/lib/rancher
curl -sSfL -o /usr/local/bin/k3s https://github.com/k3s-io/k3s/releases/download/${encodeURIComponent(K3S)}/k3s-arm64
chmod +x /usr/local/bin/k3s`),
			),
		);
	}, TIMEOUT_MS);
	afterAll(() => lab?.stop());

	test(
		"two agents join the server over the switch, each with flannel's VXLAN on its lab address, and report Ready",
		async () => {
			const ready = await start(
				server,
				`server --node-ip 10.88.0.11 --flannel-iface eth1 --token ${TOKEN} --disable-network-policy --disable=traefik,servicelb,metrics-server,local-storage`,
				"/etc/rancher/k3s/k3s.yaml",
			);
			console.log(`server, ${SERVER_MIB} MiB: Ready ${ready.toFixed(0)} s after launch`);
			await Promise.all(
				agents.map(async (agent, i) => {
					const ready = await start(
						agent,
						`agent --server https://10.88.0.11:6443 --token ${TOKEN} --node-ip 10.88.0.1${i + 2} --flannel-iface eth1`,
						"/var/lib/rancher/k3s/agent/kubelet.kubeconfig",
					);
					console.log(`${agent.name}, ${AGENT_MIB} MiB: Ready ${ready.toFixed(0)} s after launch`);
				}),
			);

			expect(await kubectl("get nodes -o jsonpath={.items[*].metadata.name}")).toBe("node1 node2 node3");
			for (const [i, m] of lab.machines.entries()) {
				const annotations = `{.metadata.annotations.flannel\\.alpha\\.coreos\\.com/backend-type} {.metadata.annotations.flannel\\.alpha\\.coreos\\.com/public-ip}`;
				expect(await kubectl(`get node ${m.name} -o 'jsonpath=${annotations}'`)).toBe(`vxlan 10.88.0.1${i + 1}`);
				expect(await m.run("ip -d link show flannel.1")).toMatch(
					new RegExp(`vxlan id 1 local 10\\.88\\.0\\.1${i + 1} dev eth1 .*dstport 8472`),
				);
			}
		},
		TIMEOUT_MS,
	);

	test(
		"a pod on one agent reaches a pod on the other by its pod address",
		async () => {
			// The node can be Ready before the namespace has its service account, which a pod needs.
			await server.run(
				`timeout 300 sh -c 'until IPTABLES_MODE=nft k3s kubectl get serviceaccount default; do sleep 1; done' > /dev/null 2>&1`,
			);
			await kubectl(`apply -f - <<'EOF'\n${webPod("node2")}---\n${webPod("node3")}EOF`);
			await kubectl(`wait --for=condition=Ready pod/web-node2 pod/web-node3 --timeout=${READY_S}s`);
			const ip2 = await kubectl("get pod web-node2 -o jsonpath={.status.podIP}");
			const ip3 = await kubectl("get pod web-node3 -o jsonpath={.status.podIP}");
			expect(ip2).toMatch(/^10\.42\.\d+\.\d+$/);
			expect(ip3).toMatch(/^10\.42\.\d+\.\d+$/);
			expect(ip2.split(".")[2]).not.toBe(ip3.split(".")[2]);

			expect(await kubectl(`exec web-node3 -- wget -T 10 -qO- http://${ip2}:8080/index.html`)).toBe("hello-from-node2");
			expect(await kubectl(`exec web-node2 -- wget -T 10 -qO- http://${ip3}:8080/index.html`)).toBe("hello-from-node3");
			for (const agent of agents) {
				console.log(`${agent.name}: ${(await agent.run("free -m | sed -n 2p")).trim()}`);
			}
		},
		TIMEOUT_MS,
	);

	test(
		"a service answers from the server, which runs none of its pods, from each of the agents' pods",
		async () => {
			await kubectl(`apply -f - <<'EOF'
apiVersion: v1
kind: Service
metadata: { name: web }
spec: { selector: { app: web }, ports: [{ port: 80, targetPort: 8080 }] }
EOF`);
			const clusterIp = await kubectl("get service web -o jsonpath={.spec.clusterIP}");
			expect(clusterIp).toMatch(/^10\.43\.\d+\.\d+$/);
			await server.run(
				`timeout 120 sh -c 'until wget -T 5 -qO- http://${clusterIp}/index.html; do sleep 1; done' > /dev/null`,
			);
			const answers = await server.run(
				`for i in $(seq 30); do wget -T 10 -qO- http://${clusterIp}/index.html; done | sort -u`,
			);
			expect(answers).toBe("hello-from-node2\nhello-from-node3\n");

			await kubectl(`apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: { name: client }
spec:
  nodeName: node1
  containers: [{ name: client, image: "busybox:1.37", command: [sleep, "3600"] }]
EOF`);
			await kubectl(`wait --for=condition=Ready pod/client --timeout=${READY_S}s`);
			expect(await kubectl("exec client -- wget -T 10 -qO- http://web.default.svc.cluster.local/index.html")).toMatch(
				/^hello-from-node[23]$/,
			);
		},
		TIMEOUT_MS,
	);
});
