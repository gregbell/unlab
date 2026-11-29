import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { CableQueue } from "./cable-queue.ts";

interface Item {
	readonly due: number;
	readonly n: number;
}

describe("a cable queue", () => {
	test("gives back what was put in by when it is due, and of those due at once, the first to come", () => {
		const q = new CableQueue<Item>();
		for (const [n, due] of [5, 1, 5, 0, 1, 9].entries()) q.push({ due, n });
		expect(q.take().map(({ n }) => n)).toEqual([3, 1, 4, 0, 2, 5]);
		expect(q.size).toBe(0);
	});

	test("is in the order a stable sort by due gives, whatever is put in and taken out between", () => {
		const op = fc.oneof(fc.integer({ min: 0, max: 20 }), fc.constant("shift" as const));
		fc.assert(
			fc.property(fc.array(op, { maxLength: 300 }), (ops) => {
				const q = new CableQueue<Item>();
				let sorted: Item[] = [];
				let n = 0;
				for (const o of ops) {
					if (o === "shift") {
						expect(q.shift()).toBe(sorted.shift());
					} else {
						const item = { due: o, n: n++ };
						q.push(item);
						sorted = [...sorted, item].sort((a, b) => a.due - b.due || a.n - b.n);
					}
					expect([q.size, q.peek()]).toEqual([sorted.length, sorted[0]]);
				}
				expect(q.take()).toEqual(sorted);
			}),
		);
	});

	test("empties", () => {
		const q = new CableQueue<Item>();
		q.push({ due: 1, n: 0 });
		q.clear();
		expect([q.size, q.peek(), q.shift()]).toEqual([0, undefined, undefined]);
	});
});
