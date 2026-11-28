// The unLAB kernel that every machine boots: a release that
// .github/workflows/kernel-release.yml published from scripts/build-kernel.sh.
// After it publishes another, change this to it.

export const KERNEL = {
	name: "kernel-1",
	file: "unlab-kernel.wasm",
	size: 11440861,
	sha256: "4cb232389fcb80d0b6106ee883a504d02afcc1249594b5f385eeced4c7910d76",
	release: "https://github.com/gregbell/unlab/releases/download/kernel-1/",
};
