---
level: beginner
minutes: 20
---

# Pull the cable

What happens to a TCP stream when you cut the cable under it?

```lab setup
spawn 1 lab --name client
spawn 1 lab --name server
```

## Start a stream

On `server`, listen on port 9000 and discard what arrives.

```sh server
nc -l -p 9000 > /dev/null
```

On `client`, send it an endless stream.

```sh client
yes | nc server 9000
```

- [ ] server has a connection on port 9000

  ```sh server
  ss -tn | grep -q 'ESTAB.*:9000'
  ```

## Cut the cable

Cut the [cable](../manual/networks.md#cutting-and-removing-cables) to `client`.

```lab
link down client
```

In a second shell on `client`, watch the retransmit timer double.

```sh client
ss -ti dst server
```

- [ ] The cable to client is cut

  ```lab
  topology
  ```

  ```text expect
  …client · cut
  ```

- [ ] client has retransmitted at least three times

  ```sh client
  ss -ti dst server | grep -Eq 'backoff:([3-9]|[1-9][0-9]+)([^0-9]|$)'
  ```

## Reconnect it

Reconnect the cable. The same connection carries on.

```lab
link up client
```

- [ ] client is sending again without backoff

  ```sh client
  ss -tn dst server | grep -q ESTAB && ! ss -ti dst server | grep -q backoff
  ```

## Put the lab back

```lab teardown
rm client,server
```
