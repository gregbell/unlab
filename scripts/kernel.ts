// The unLAB kernel that every machine boots: a release that
// .github/workflows/kernel-release.yml published from scripts/build-kernel.sh.
// After it publishes another, change this to it.

export const KERNEL = {
	name: "kernel-5",
	file: "unlab-kernel.wasm",
	size: 13551017,
	sha256: "38fdbfebd872a2f4a86b89cd68232d4765966e65db2b633c2cad06d4cab9880e",
	release: "https://github.com/gregbell/unlab/releases/download/kernel-5/",
};
