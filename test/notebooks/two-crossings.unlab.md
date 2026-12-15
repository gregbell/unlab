# Where did the other 40 ms come from?

Create two Debian machines on the default switch.

```unlab
spawn 1 debian --name client
spawn 1 debian --name server
```

## Measure a baseline

On the client, save the destination in a shell variable. Compare the second and
third replies so address resolution has less influence.

```bash client
peer=server
ping -c 3 -W 2 "$peer"
```

## Change one cable

Predict how much the round trip will change.

```unlab
link up server --delay 40ms
```

The client still knows the value of `peer`.

```bash client
ping -c 3 -W 2 "$peer"
```

## Change the point of observation

Run the same probe from the server. Which packets reach the switch?

```bash server
ping -c 3 -W 2 server
```

The request and its reply each cross the affected cable once. Together they add
about 80 ms. A ping to the server's own address stays local. Scheduling can
change the measured times.

## Leave the machines running

```unlab
link up server --clear
```
