// The unLAB kernel that every machine boots: a release that
// .github/workflows/kernel-release.yml published from scripts/build-kernel.sh.
// After it publishes another, change this to it.

export const KERNEL = {
	name: "kernel-4",
	file: "unlab-kernel.wasm",
	size: 13419321,
	sha256: "e1153b20816cce895a9d38646e775c369483eea33aac55ab1c4a089936d885d1",
	release: "https://github.com/gregbell/unlab/releases/download/kernel-4/",
};
