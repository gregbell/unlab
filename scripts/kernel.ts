// The unLAB kernel that every machine boots: a release that
// .github/workflows/kernel-release.yml published from scripts/build-kernel.sh.
// After it publishes another, change this to it.

export const KERNEL = {
	name: "kernel-2",
	file: "unlab-kernel.wasm",
	size: 11818095,
	sha256: "16e42b22612d24e139df401ee5f293d5ea57d4b05f5cf9cab57917fdd9289b12",
	release: "https://github.com/gregbell/unlab/releases/download/kernel-2/",
};
