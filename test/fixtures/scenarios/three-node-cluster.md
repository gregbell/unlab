# A Kubernetes cluster of three nodes

Build this cluster in an empty lab, with lab commands alone. Three machines on
one switch run k3s, a small Kubernetes. One is the server and two are agents.
Flannel, as k3s ships it, carries pod traffic between the nodes in VXLAN. When
you are done, a pod on one node reaches a pod on another by its address, and a
service answers on a node that runs none of its pods.

Run `help` to see the commands, and `help` and a verb to read one.

## The internet

The machines download k3s and their container images, so the lab must be linked
to the CLI, `npx unlab.run`, on the person's computer. `ls` says
`internet through the CLI` of each machine when it is.

## Machines

Every machine runs the `lab` image and has 2 CPUs, an extra blank disk of 4 GiB,
and two NICs, both in `switch0`. k3s needs the cpuset controller, which a
machine of one CPU lacks.

| Machine | Memory   | `eth0`     | `eth1`          |
| ------- | -------- | ---------- | --------------- |
| server  | 1536 MiB | no address | `10.88.0.11/24` |
| agent1  | 384 MiB  | no address | `10.88.0.12/24` |
| agent2  | 384 MiB  | no address | `10.88.0.13/24` |

Keep the package gateway. It gives `eth0` of every machine the same address,
`10.0.2.15`, and the default route, which is the way to the internet. `eth1` has
the address that the nodes reach each other at. Flannel takes the first address
of the NIC it is on. With one NIC that would be `10.0.2.15` on every node.

## In every machine

Run these as root, with `sudo`.

- Make an ext4 file system on the extra disk, `/dev/wdc`, and mount it at
  `/var/lib/rancher`. k3s keeps its containers there. The machine's own files
  are an overlay, which cannot hold them.
- Download k3s `v1.37.2+k3s1` for arm64 to `/usr/local/bin/k3s` and make it
  executable. It is at
  `https://github.com/k3s-io/k3s/releases/download/v1.37.2%2Bk3s1/k3s-arm64`.

## The server

Start `k3s server` on server, in the background, with its output in a file.

- Put `IPTABLES_MODE=nft` in its environment, as `sudo env IPTABLES_MODE=nft`
  does. The kernel has nftables and not the older iptables, which k3s would
  choose here.
- `--node-ip 10.88.0.11 --flannel-iface eth1`
- `--token three-nodes`
- `--disable-network-policy`
- `--disable=traefik,servicelb,metrics-server,local-storage,gateway-api-crd`

`sudo k3s kubectl get nodes` on server lists the nodes. Wait until it says that
server is Ready, which takes a minute or more.

## The agents

When server is Ready, start `k3s agent` on agent1 and on agent2 in the same way,
with `IPTABLES_MODE=nft` in its environment.

- `--server https://10.88.0.11:6443`, by the address. Given the name, an agent
  can end while it joins.
- `--token three-nodes`
- `--node-ip` with the machine's own `eth1` address, and `--flannel-iface eth1`

Wait until `get nodes` says that all three are Ready, and until
`sudo k3s kubectl get serviceaccount default` finds the account that pods need.

## Pods and a service

Make these on server with `sudo k3s kubectl`. A pod runs on the node that its
`spec.nodeName` names.

| Pod    | Node   | Image          | Command                    | Label     |
| ------ | ------ | -------------- | -------------------------- | --------- |
| web1   | agent1 | `busybox:1.37` | `httpd -f -p 8080 -h /etc` | `app=web` |
| web2   | agent2 | `busybox:1.37` | `httpd -f -p 8080 -h /etc` | `app=web` |
| client | server | `busybox:1.37` | `sleep 86400`              | none      |

Each web pod serves its own name at `/hostname`. A ClusterIP service called
`web` sends its port 80 to port 8080 of the pods labelled `app=web`.

## Done

- `get nodes` says that server, agent1 and agent2 are Ready.
- `get pods -o wide` says that web1, web2 and client are Running, each on its
  node, with an address in that node's part of `10.42.0.0/16`.
- In web1, `wget -qO- http://<web2's address>:8080/hostname` prints `web2`.
- In client, `wget -qO- http://web/hostname` prints `web1` or `web2`, and over
  twenty tries it prints both.
- While web1 fetches from web2, `capture udp` on the cable of agent1's `eth1`
  shows UDP between agent1 and agent2. The packets go between `10.88.0.12` and
  `10.88.0.13`, to port 8472, with the pods' packets inside.
