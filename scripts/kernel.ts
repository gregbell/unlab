// The unLAB kernel that every machine boots: a release that
// .github/workflows/kernel-release.yml published from scripts/build-kernel.sh.
// After it publishes another, change this to it.

export const KERNEL = {
	name: "kernel-6",
	file: "unlab-kernel.wasm",
	size: 15000106,
	sha256: "0b4c26a215258e63c88c96d8143cd5b258b977aa10b2859a215033ae52418d51",
	release: "https://github.com/gregbell/unlab/releases/download/kernel-6/",
};
