// The unLAB kernel that every machine boots: a release that
// .github/workflows/kernel-release.yml published from scripts/build-kernel.sh.
// After it publishes another, change this to it.

export const KERNEL = {
	name: "kernel-3",
	file: "unlab-kernel.wasm",
	size: 11882244,
	sha256: "179614aced4b5c468a10e62863d452ab8d4cc1a63f12217745fe69950700f9ee",
	release: "https://github.com/gregbell/unlab/releases/download/kernel-3/",
};
