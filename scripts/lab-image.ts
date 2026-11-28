// The lab image that is published and pinned. After scripts/build-lab-image.ts
// makes another, publish it as a release of its own and change this to it,
// with the one it replaces as `before`.

export const LAB_IMAGE = {
	name: "lab",
	file: "lab.erofs",
	size: 17317888,
	sha256: "e3403c188de6666ed402f12cd9c1d4ed333080b457de19a00688c2068abebbc7",
	image: "lab-2",
	release: "https://github.com/gregbell/unlab/releases/download/lab-image-2/",
	/** What unkernel's own images were at when it was built from one. It must be built again when they move on. */
	abi: 4,
	/** The image this one replaced, so CI can say how much it grew. */
	before: { image: "lab-1", size: 16297984 },
};
