import { describe, expect, it } from "vitest";
import { checkpointDatabase, databaseOf, extraStore, rootStore, storesOf, workerScope } from "./disk-stores.ts";

const LAB = "0b9d4c1e-7a52-4f3b-9c8e-2d6f1a3b5c7d";

describe("disk store names", () => {
	it("keeps the desktop's names as they have always been, which saved labs open again", () => {
		expect(rootStore(3, 0, "")).toBe("unlab-node3");
		expect(rootStore(3, 2, "")).toBe("unlab-node3.set2");
		expect(extraStore(3, 2, 1, "")).toBe("unlab-node3.set2.extra1-v1");
		expect(storesOf(3, 0, 2, "")).toEqual(["unlab-node3-v1", "unlab-node3.extra1-v1", "unlab-node3.extra2-v1"]);
		expect(checkpointDatabase(3, 4, "")).toBe("kwdisk:unlab-node3.set4.checkpoint");
		expect(databaseOf("unlab-node3-v1")).toBe("kwdisk:unlab-node3-v1");
	});

	it("gives a worker that was told no scope the desktop's names", () => {
		expect(rootStore(3, 0, workerScope())).toBe("unlab-node3");
	});

	it("puts a Notebook lab's disks under its own scope", () => {
		expect(storesOf(1, 0, 1, LAB)).toEqual([`nb.${LAB}.unlab-node1-v1`, `nb.${LAB}.unlab-node1.extra1-v1`]);
		expect(checkpointDatabase(1, 3, LAB)).toBe(`kwdisk:nb.${LAB}.unlab-node1.set3.checkpoint`);
	});
});
