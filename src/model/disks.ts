import { machineList } from "./topology.ts";
import type { DiskSets, GiB, LabState, MachineSpec } from "./types.ts";

export const MAX_EXTRA_DISKS = 4;
export const MAX_EXTRA_GIB = 64;

export function parseGiB(size: unknown): GiB | null {
	return typeof size === "number" && Number.isInteger(size) && size >= 1 && size <= MAX_EXTRA_GIB
		? (size as GiB)
		: null;
}

/** wda is the image, which no one writes. */
const DEVICES = ["/dev/wdb", "/dev/wdc", "/dev/wdd", "/dev/wde", "/dev/wdf"] as const;
export type Device = (typeof DEVICES)[number];

export interface Disk {
	/** What the guest calls it. */
	readonly device: Device;
	readonly gib: number;
}

/** Every disk the machine keeps, the root's first. */
export function disksOf({ disks }: Pick<MachineSpec, "disks">): readonly Disk[] {
	return [Number(disks.root), ...disks.extra].flatMap((size, i) => {
		const device = DEVICES[i];
		return device === undefined ? [] : [{ device, gib: size }];
	});
}

/** The machine's disks and its checkpoints before anything has been saved or restored. */
export const FIRST_SETS: DiskSets = { live: 0, next: 1, checkpoints: [] };

/** `12.5 MiB`. */
export function sizeText(bytes: number): string {
	return `${(bytes / 2 ** 20).toFixed(1)} MiB`;
}

/**
 * Whether the lab has no use for a set of a machine's disks: the machine of that number is gone, or the set is
 * neither its live one nor a checkpoint's. Only the numbers and sets the lab has given out count, so a lab whose
 * record was lost leaves every disk alone.
 */
export function unusedDiskSets(
	state: Pick<LabState, "machines" | "rail" | "nextN">,
): (n: number, set: number) => boolean {
	const kept = new Map(machineList(state).map(({ n, sets }) => [n, sets]));
	return (n, set) => {
		const sets = kept.get(n);
		if (!sets) return n < state.nextN;
		return set < sets.next && set !== sets.live && sets.checkpoints.every((checkpoint) => checkpoint.set !== set);
	};
}
