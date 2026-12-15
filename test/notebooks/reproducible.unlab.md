# Every step is in the document

```unlab
spawn 1 debian --name client
```

```bash client
peer=server
```

```bash client
test "${peer-}" = server
```
