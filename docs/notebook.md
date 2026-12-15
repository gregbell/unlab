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

## Qualification notes

Use [Notebooks](notebooks.md) for syntax, recovery, guest limits and the four
fixtures. Development started from 96a6097. Browser tests use Chromium
156.0.8078.79 on Debian 13, unkernel 0.3.0-261129-61519ce, kernel-6 and
debian-13.7-d52108f96c62d403. The early experiment above now runs against the
staged-file implementation. The guest image did not need changes.

The following table maps the handoff to evidence. Each entry describes the part
exercised. A passing test does not qualify every variant in its row.

| Cases         | Evidence and limits                                                                                                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N01, N25      | The Playwright creation test types a heading, uses slash insertion and reloads. Physical touch and screen readers still need review.                                                                                                                     |
| N02, N11      | The Two crossings browser test runs six cells, checks the remote address and switch ICMP, and rejects duplicate provisioning. The end-to-end test edits the delay and compares the exported file.                                                        |
| N03–05, N16   | The Debian runtime test checks the console and sh1 PID, variables, function, directory, loop, here-document, foreground input, conflict and interrupt recovery. The existing engine tests cover drafting.                                                |
| N06, N26      | The working run test changes shell state through a floating terminal and minimizes it. Neighbors is checked at 1320, 390 and 320 pixels. Window gestures and theme changes with active selection remain partly manual.                                   |
| N07, N15, N20 | Source unit tests cover inactive fences, malformed targets, empty bodies, long delimiters and untouched BOM and CRLF ranges. The editor test changes session, duplicates and reloads a pasted fence.                                                     |
| N08, N18–19   | The remote import test checks inert markup, review cancellation and no refetch after editing. A second tab gets an independent draft. Migration from unknown schemas has no automated recovery test.                                                     |
| N09, N12, N21 | Runtime tests check identical names, startup failure, active ownership, repeated cleanup and fresh disks. Five verification lifetimes include cancellation. The save failure test exercises Markdown recovery. No heap or listener census was performed. |
| N10           | Working and clean runs use different guests. The terminal-only fixture fails in Verify and the documented assignment passes.                                                                                                                             |
| N13–14, N23   | Abort and failed boot paths are exercised. The full deadline, ignored interrupt, edit races and shell replacement during submission still need dedicated end-to-end cases.                                                                               |
| N17, N22      | Block output tests split UTF-8 and prompt bytes and cross the display budget. Interactive resize and full-lab eviction under sustained load still need verification.                                                                                     |
| N24           | Desktop and exercise regression checks belong to the full browser, integration and Playwright suites. Direct internet and repository access are environment dependent.                                                                                   |

## Rollback

Disable the Notebook branch in main.ts and show a recovery page at the same path
before requesting the desktop lock. Keep the Markdown export and versioned draft
reader available. Do not clear local storage or delete databases by machine
number. Reclaim temporary databases only after checking their owner locks. Leave
the desktop workspace and its disk namespace intact.
