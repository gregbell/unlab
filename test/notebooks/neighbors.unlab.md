# How Linux learns a MAC address

You know the IP address of a machine on your network. To send it an Ethernet
frame, you also need its MAC address. How does Linux find it?

```unlab
spawn 1 lab --name client
spawn 1 lab --name server
topology
```

## Ask the network

Send one ping from `client` to `server`, then read the client’s neighbor table.

```sh client
peer=server
ping -c 1 "$peer" > /dev/null
ip neigh show dev eth0
```

The entry for `10.88.0.12` gives us a MAC address. Where did it come from?

## Check the reply

Open the packet capture for the ping. Find the ARP reply and compare its sender
address with the address on the server’s network card.

```sh server
cat /sys/class/net/eth0/address
```

The two addresses match. The client learned the server’s MAC address from the
ARP reply and saved it in the neighbor table.

## Send another ping

While the entry is still reachable, ping the same machine again. Do you see
another ARP request?

```sh client
ping -c 1 "$peer"
```
