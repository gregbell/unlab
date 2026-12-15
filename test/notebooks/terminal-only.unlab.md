# Did we forget a step?

```unlab
spawn 1 debian --name client
```

Set `peer=server` manually in the client terminal for the working run. A clean
verification should fail at this assertion.

```bash client
test "${peer-}" = server
```
