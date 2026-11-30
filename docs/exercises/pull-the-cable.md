---
level: beginner
minutes: 20
---

# Pull the cable

You are halfway through a database dump or an SSH session when a switch port
flaps or someone pulls a patch cable. Does the TCP connection drop right away,
or does it survive? And if nobody is sending anything when the cable comes out,
does either side ever find out?

TCP has no wire-level signal for a broken path. A host only discovers that
packets have stopped arriving when it sends data and waits for an
acknowledgement that never comes. In this exercise you build a two-machine
connection, cut the cable while the connection is idle, push data into the
broken path, recover it, and then compare what happens to a bulk stream. You
watch Linux's retransmission timer, send queue, and socket state at each step.

```lab setup
spawn 1 lab --name client
spawn 1 lab --name server
```

## Open an idle connection

Start with a connection that carries almost no traffic. On `server`, listen on
port 9000 and print whatever arrives.

```sh server
nc -l -p 9000
```

On `client`, connect to `server` on port 9000. Leave both terminals open.

```sh client
nc server 9000
```

Type `hello` and press Enter in `client`'s terminal. You should see `hello`
appear on `server`. Now leave both terminals alone so the connection sits idle.

- [ ] Both `client` and `server` have an established TCP connection on port 9000

  ```sh server
  ss -tn | grep -q 'ESTAB.*:9000'
  ```

## Cut the cable while idle

Cut the [cable](../manual/networks.md#cutting-and-removing-cables) to `client`.

```lab
link down client
```

Wait five seconds, then open a second terminal on `client` and another on
`server` (right-click each machine in **Rack manager** and choose **New
terminal**, or run `sh client` and `sh server` in the command bar). Inspect the
socket on both machines.

```sh client
ss -tio dst server
```

```sh server
ss -tio sport = :9000
```

Look at the state column on both sides. Neither `client` nor `server` has
dropped the connection. Both still report `ESTAB`, with `Send-Q` at `0` and no
`timer:` field running.

Why? Neither side has sent a packet since the cable was cut, so neither side has
had any reason to notice that the path is gone. Cutting the cable at the switch
drops frames silently. TCP does not send probes on an idle connection unless
keepalive is enabled.

<details>
<summary>Check what happens to the switch MAC table too</summary>

Run `macs switch0` in the command bar. The switch flushed `client`'s learned
address when the cable went down (`flushed, link down`), even though both TCP
stacks still believe the connection is healthy.

</details>

- [ ] The cable to `client` is cut

  ```lab
  topology
  ```

  ```text expect
  …client · cut
  ```

- [ ] Both sides still report `ESTAB` while the cable is cut and idle

  ```sh client
  ss -tn dst server | grep -q ESTAB
  ```

## Send data into the black hole

Now see what changes as soon as `client` has bytes to deliver. In `client`'s
first terminal (where `nc` is running), type a line such as `are you there?` and
press Enter.

Watch the socket on `client` every second for 10 to 15 seconds.

```sh client
watch -n 1 ss -tio dst server
```

Press Ctrl+C to stop `watch` when you have seen several retransmissions. Look at
four fields in the output:

- **`Send-Q`**: no longer `0` (for `are you there?` plus its newline, `15`
  bytes). Those are the bytes `nc` handed to the kernel that `server` has not
  acknowledged yet.
- **`timer:(on, ...)`**: the retransmission timeout (RTO) countdown, followed by
  the number of retransmissions so far.
- **`rto:`**: the current retransmission timeout in milliseconds. Each time the
  timer expires without an ACK, Linux doubles it (exponential backoff): roughly
  210 ms, 420 ms, 840 ms, 1.68 s, 3.36 s, 6.72 s.
- **`backoff:`**: how many consecutive timeouts have fired. You will also see
  `unacked:1` and `retrans:1/N` climbing as retries go out.

Meanwhile, check `server` in its second terminal.

```sh server
ss -tio sport = :9000
```

`server` still shows `ESTAB` with `Send-Q` at `0`, no `timer:`, and no
`backoff:`. It has received nothing, so it still has no idea the cable is cut or
that `client` is trying to send. You can also open
[Packet capture](../manual/networks.md#packet-capture) and filter for `tcp` to
see the silence: `client`'s retransmissions are dropped at the cut cable before
they ever reach `switch0`.

<details>
<summary>How long would Linux keep trying before giving up?</summary>

Linux retries unacknowledged data up to `net.ipv4.tcp_retries2` times (default
`15`). Because each timeout doubles up to `120` seconds, `client` will keep this
connection alive for roughly 15 minutes before returning `ETIMEDOUT` to `nc`.
You can inspect the limit on `client` with `sysctl net.ipv4.tcp_retries2`.

</details>

- [ ] `client` has unacknowledged bytes queued and has backed off at least three
      times

  ```sh client
  ss -ti dst server | grep -Eq 'backoff:([3-9]|[1-9][0-9]+)([^0-9]|$)'
  ```

## Reconnect and watch it recover

Reconnect the cable before `client` gives up.

```lab
link up client
```

Watch `server`'s `nc` terminal. The line you typed while the cable was cut does
not arrive right away. It arrives when `client`'s current retransmission timer
next expires and resends the segment. If `backoff` had reached 4 or 5, you may
wait several seconds even after the cable is back up.

Once `server` receives the segment and sends an ACK, inspect `client`'s socket
again.

```sh client
ss -tio dst server
```

`Send-Q` drops back to `0`, `timer:` and `backoff:` disappear, and `rto:` resets
toward its normal baseline. The exact same TCP connection (same ports, same
sequence numbers) carried on across the outage without `nc` ever seeing an
error.
<details>
<summary>Why did recovery wait for the timer instead of happening immediately?</summary>

TCP on `client` did not know the cable was reconnected. It was sleeping until
the backed-off RTO expired. A brief outage that triggers several backoffs can
therefore stall a connection for seconds after the network is already fixed.

</details>

- [ ] The cable to `client` is up again

  ```lab
  topology
  ```

  ```text expect
  …client · up
  ```

- [ ] `client` delivered the queued data and cleared its backoff

  ```sh client
  ss -tn dst server | grep -q ESTAB && ! ss -ti dst server | grep -q backoff
  ```

## Now watch a bulk stream stall and resume

An interactive line only puts a few bytes in flight. What happens when a sender
is pushing as fast as it can?

Stop both `nc` processes with Ctrl+C, then start a sink on `server` and an
endless stream from `client`.

```sh server
nc -l -p 9000 > /dev/null
```

```sh client
yes | nc server 9000
```

Cut the cable again and inspect `client`'s socket.

```lab
link down client
```

```sh client
ss -tio dst server
```

Compare `Send-Q` now with what you saw for a single line. Instead of 15 bytes,
`Send-Q` grows to tens or hundreds of kilobytes as the kernel send buffer fills.
Once the buffer is full, `nc`'s `write()` call blocks, which backpressures `yes`
through the pipe until the whole pipeline pauses.

Reconnect the cable and watch `ss -tio dst server` again. As soon as the next
retransmission gets through, the send queue drains and the stream resumes on the
same connection.

```lab
link up client
```

- [ ] `client` is streaming again without backoff

  ```sh client
  ss -tn dst server | grep -q ESTAB && ! ss -ti dst server | grep -q backoff
  ```

## What you observed

- **TCP does not detect a silent cut on an idle connection.** Both sides stay
  `ESTAB` until one tries to send (or a keepalive probe fires).
- **Only the sender notices first.** Unacknowledged bytes sit in `Send-Q` while
  Linux retransmits with exponential backoff (`rto` doubling, `backoff` counting
  up). The silent peer still sees a healthy connection.
- **Connections survive outages longer than you might expect.** With default
  `tcp_retries2`, a Linux sender retries for minutes; when the path returns, the
  same connection resumes once the current backoff timer expires.
- **Backpressure travels up to the application.** A bulk sender fills `Send-Q`
  and blocks on `write()`, pausing the program without breaking the socket.

## Put the lab back

```lab teardown
rm client,server
```
