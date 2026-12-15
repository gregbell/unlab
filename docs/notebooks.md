# Notebooks

Open `/notebook` in a browser with the mirrored kernel and guest images. Start
writing Markdown or use the file menu to open
[Two crossings](../test/notebooks/two-crossings.unlab.md). A new document has no
machines. Opening a document does not run its commands.

## Write and run

Click prose to edit it. Type `/` on an empty line or use **+** to insert a
command. The Arrow keys and Enter choose from the menu, and Escape closes it and
keeps the slash. Choose **unLAB** for Lab Commands and **Shell** for a shell
command. Choose a destination beside the code. A name can refer to a machine an
earlier command will create.

```unlab
spawn 1 debian --name client
spawn 1 debian --name server
```

```bash client
peer=server
cd /tmp
```

```bash client
pwd
ping -c 3 "$peer"
```

Run a cell with its play button. Shift+Enter advances after success. The machine
menu and **Open terminal** use the same live shell as the cell. Minimizing or
closing the window leaves the shell running. Run the Lab Command `sh client` to
open a separate session, then target `bash client:sh1`. The bare machine name
always selects its console.

Use a top-level, unindented, closed fence of three or more backticks or tildes.
Use `unlab` alone, or `bash` or `sh` followed by one machine or session.
Untargeted code, quoted examples and unknown languages stay inactive. A Lab
Command cell runs one nonblank line at a time and stops on a failure. A shell
cell runs in the current shell. Its last exit status determines success. Use
explicit assertions or `&&` when each step must succeed.

A foreground reader waits for input from its own terminal. Interrupt asks the
guest to stop. If it ignores the signal, check the terminal before continuing.
Replacing or exiting the shell, changing its prompt or disabling prompt markers
can prevent completion. Recover with a fresh session or restart the lab. The
runner sources a temporary file as the guest's user. Shell operations that
depend on the name of the source file, traps or positional parameters can behave
differently from a pasted command.

## Reproduce an observation

**Run all** uses the current lab. It can fail on a duplicate machine name.
**Restart and run all** discards that lab. **Verify** runs in a separate empty
lab with a 180-second deadline per cell. It cannot see manual terminal changes.
Compare [Terminal only](../test/notebooks/terminal-only.unlab.md) with
[Reproducible](../test/notebooks/reproducible.unlab.md).

In Two crossings, compare the later replies before and after the cable change.
The request travels across the server's cable once and the reply crosses it
again. A 40 ms delay adds about 80 ms to the round trip. Try 80 ms for about 160
ms of added delay. Browser scheduling and initial address resolution affect
measurements. A ping to the server's own address stays inside that guest. **Show
packets** shows traffic during the recorded interval, which can include
unrelated work.

## Save and share

The browser stores Markdown locally. Reloading loses shell state, guest files,
captures and results. Use **Export Markdown** for a portable copy, especially
after a failed save. A second tab opening a live draft gets its own copy. If a
draft is missing, use the file menu to open a recent draft or an exported file.

An HTTPS import requires a browser-readable URL. If the site denies access,
download the file and use **Open Markdown**. **Copy share link** opens the
remote source. It excludes local edits and can change when a branch changes. Use
an immutable revision where possible. Inspect source for secrets before sharing.
Review every imported command before execution. Guests can talk to one another
and use the package gateway where enabled. Notebook labs do not register the
desktop CLI, agent integration or SSH sharing.
