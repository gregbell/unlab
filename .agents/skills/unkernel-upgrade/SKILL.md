---
name: unkernel-upgrade
description: Move unLAB to a newer upstream unkernel and release the unLAB kernel built from it. Use when bumping the `unkernel` package, or rebuilding the kernel on a newer upstream.
---

# Upgrade unkernel

One pull request carries the package bump and the pin of the kernel built from it. `scripts/check-kernel.ts` fails the PR until both change. Read README.md "Release the kernel" first.

Work on a branch `kernel/unkernel-<version>`. Keep `.kernel/` in the main checkout, because a fresh worktree has no caches.

1. **Choose the version.** Take the newest from `npm view unkernel versions`. List upstream's commits and changed files since the pinned version with `gh api repos/pithings/unkernel/compare/<old-commit>...<new-commit>`. Note every change under `kernel/` (the build script, the Linux series, `kw_defconfig`) and under `js/` (the SDK). Done when you can name every upstream change that touches the kernel build or an SDK API unLAB calls.

2. **Bump the package.** Set `unkernel` in `package.json`, run `npm install`, then `npm run distros`. `distros.json` then pins that release's images. Fix the breaks `npm run typecheck` and `npm test` show in `src/` and `cli/`. Done when both pass.

3. **Rebase the config.** `kernel/kw_defconfig` is upstream's `kw_defconfig` plus one unLAB block, which starts "unLAB's own options". Upstream's file is in its Linux patch `wasm-add-kw_defconfig`. Take it from the new tag, and from the old tag to see what upstream changed. Write upstream's new file, then add unLAB's block back. Drop each line that upstream now sets the same way. Settle each line that upstream sets the other way, such as `# CONFIG_BPF_SYSCALL is not set`, in unLAB's favour, and remove upstream's line. Do the same for `kernel/kw_smp.config` against upstream's `kw_smp.config`. Done when every line of the old block is either still in the block or set identically by upstream.

4. **Check the build script.** Diff upstream's `kernel/build.sh` between the two tags. `scripts/build-kernel.sh` copies its patch order, `LINUX_REPO` and `LINUX_BASE` parsing, `smp` and `kernel` steps, bundle path and custom section names. Follow upstream where it moved. Done when each assumption is checked against the new file.

5. **Build.** Run `scripts/build-kernel.sh`. It applies `kernel/patches/linux/` after upstream's series. When one of those patches fails to apply, rebase it as the README says. When upstream fixed its cause, delete it. The build fails on a dropped Kconfig option or a new import. Fix the config or a patch, never the check. A new version deletes `.kernel/unkernel` and its caches. When upstream's LLVM pin is unchanged, first move the old checkout to `.kernel/unkernel-<old>`. Then copy its `vendor/build/lld22`, `vendor/src/llvm22` and `vendor/toolchain` into an empty `.kernel/unkernel`, so wasm-ld is not rebuilt. The script keeps caches it finds before its first checkout. Done when the build exits 0 and `.kernel/out/report.md` exists.

6. **Budget.** Read the growth beside the pinned kernel in `report.md`. Over 500,000 bytes gzipped or 10% boot time, the user decides. Measure each new upstream group's share with a scratch build without it, and give the user the table. The user then either signs off, and the PR gets the label `kernel budget signed off`, or names groups to leave out of the config. Done when the growth is in budget or the user has decided.

7. **Test on the pinned kernel.** With the new package and the old kernel, run `npm run test:integration` and `UNLAB_K3S=1 npx vitest run --project integration test/integration/k3s.test.ts test/integration/k3s-cluster.test.ts`. This separates SDK and image breaks from kernel breaks. Done when both pass.

8. **Test on the new kernel.** Copy `.kernel/out/unlab-kernel.wasm` over `public/distros/unlab-kernel.wasm`. The page checks the kernel against `distros.json`, so set that file's kernel size and SHA-256 locally for e2e. Run the step 7 commands, `npx playwright test`, `npm run test:browser`, and `npm run check`. Run one Playwright run at a time, because two runs share `test-results/` and fail each other. Root-cause each failure. Then restore both files with `npm run distros` and `git checkout public/distros/distros.json`. Done when every suite passes on the new kernel.

9. **Open the PR and release.** Push, and open the PR with its release step still to do. The Kernel budget check fails until step 10. Ask the user to run **Release the kernel** on the PR's branch. It runs for the repository owner only. A release tags its commit, and `GITHUB_TOKEN` cannot tag a commit that changes `.github/workflows/`, so a workflow change lands on main first in its own PR. Rebase the branch onto main after it merges. Its first run on a new version rebuilds wasm-ld, about 40 minutes. A second run on the same branch restores its caches and takes about 2. Done when the run publishes `kernel-<n>`.

10. **Pin the release.** Set `scripts/kernel.ts` to `kernel-<n>`, with the size and SHA-256 from its release notes. Check that the banner in the release notes matches the one in `.kernel/out/report.md`, so the release is the kernel you tested. Run `npm run distros`, and run the step 8 suites on the mirrored file. Push. Done when the PR's checks pass, Kernel budget included.

11. **Merge and check the live site.** Merge when the user says to. After Pages deploys, confirm `https://unlab.run/distros/distros.json` pins `kernel-<n>`. Open the site, spawn two machines with `--cpus 2`, and check that `uname -v` prints the release's banner, `nproc` prints 2, and one machine pings the other. When the browser tool cannot reach the site, use a throwaway Playwright spec with `https://unlab.run` as its base URL and its own `outputDir`, then delete it. Delete `.kernel/unkernel-<old>`. Done when the live site boots the new kernel.

## Building on NixOS

Run `scripts/build-kernel.sh` with the toolchain in place:

```sh
nix shell nixpkgs#llvmPackages_22.{clang,llvm,lld} nixpkgs#zig_0_16 \
  nixpkgs#{cmake,ninja,flex,bison,bc,gnum4,python3,perl,gnumake} --command \
  env NIX_HARDENING_ENABLE= LD_LIBRARY_PATH="$(nix eval --raw nixpkgs#stdenv.cc.cc.lib)/lib" \
  scripts/build-kernel.sh
```

Point `.kernel/unkernel/vendor/toolchain/bin/clang` at `llvmPackages_22.clang-unwrapped`'s clang. The nix wrapper adds host flags that fail `-Werror` for wasm64. A build here differs from CI's only in its compiler strings.
