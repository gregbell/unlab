import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

function mirrored(file: string, missing: string): string {
	const path = fileURLToPath(new URL(`../../public/distros/${file}`, import.meta.url));
	if (!existsSync(path)) throw new Error(missing);
	return path;
}

/**
 * An image `npm run distros` mirrored and checked. unkernel's fetchDistro()
 * downloads instead, and two machines that start on an empty cache race to
 * rename the same partial file.
 */
export function imagePath(name: string): string {
	return mirrored(`${name}.erofs`, `No ${name} image. Run: npm run distros -- ${name}`);
}

/** The unLAB kernel `npm run distros` mirrored and checked: what every machine boots. */
export function kernelPath(): string {
	return mirrored("unlab-kernel.wasm", "No unLAB kernel. Run: npm run distros");
}
