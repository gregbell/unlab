# Notebook engineering notes

## Phase 0 — interactive shell experiment

Baseline 96a6097, Node 24.22.3, npm 11.19.1. No ADR directory or matching open
Notebook issue was found. The baseline check passed (3,137 unit tests). The
guest harness uses Chromium, kernel-6 and the Debian image in
`public/distros/distros.json`. Run with `npm run distros -- alpine debian lab`
and `npm run test:browser -- runtime.browser.test`.

The desktop binds the registry to the store and engine in main.ts. The exercise
reader uses exerciseShell, which starts a supervised process with closed stdin.
For Notebook cells, keep the console or named PTY alive. Engine injection
rejects a busy or drafted session and sends one carriage return. Its mark reads
from a mounted screen, so before mount we must observe the byte stream at
screen.write. The test uses a short, controlled Bash expression with escaped
newlines to prove that stdin stays available. This test framing is unsuitable
for arbitrary source, long lines or control characters. Stage source separately
and invoke it in the current shell. Check the interpreter and PID in the guest.
Keep the tokened prompt as the completion signal. After interactive input the
tracker may wait for a quiet interval to distinguish typeahead. Wait for
readiness before the next cell.

Only CLI abort currently sends Ctrl-C. A Notebook interrupt must signal the
foreground job and observe recovery before reuse. A lost prompt makes the
outcome unknown. Track host table publication through completion of the guest
update on every affected machine before allowing a dependent run.

## Isolation boundary

Branch before the desktop Web Lock and workspace key (unlab.workspace.v1),
desktop layout (unlab.desktop.layout.v1), update history (unlab.updates-seen.v1)
and CLI memory (unlab.cli.v1). Avoid the unlab.cli channel, agent registration,
CLI, SSH, host mounts and general forwarding. Keep the package gateway and
virtual network local to each runtime. Scope IndexedDB roots, extra disks and
checkpoints outside the desktop kwdisk:unlab-node prefix. Use a unique owner
lock for each temporary lab and check ownership before reclaiming leftovers.
