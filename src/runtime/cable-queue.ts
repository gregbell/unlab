/**
 * What waits on one way along a cable, in the order it is due. Of two that are due at once, the one that came
 * first goes first, so a frame that skips a delay is ahead of those that take it and behind those due before it.
 * A binary heap: putting one in and taking one out cost the log of how many wait.
 */
export class CableQueue<T extends { readonly due: number }> {
	readonly #items: T[] = [];
	/** When each came, which orders those due at once. */
	readonly #came: number[] = [];
	#count = 0;

	get size(): number {
		return this.#items.length;
	}

	/** The one that is due first, or undefined when none waits. */
	peek(): T | undefined {
		return this.#items[0];
	}

	push(item: T): void {
		const items = this.#items;
		const came = this.#came;
		let at = items.length;
		items.push(item);
		came.push(this.#count++);
		while (at > 0) {
			const up = (at - 1) >> 1;
			if (!this.#before(at, up)) break;
			this.#swap(at, up);
			at = up;
		}
	}

	shift(): T | undefined {
		const items = this.#items;
		const first = items[0];
		const last = items.pop();
		const lastCame = this.#came.pop();
		if (items.length === 0 || last === undefined || lastCame === undefined) return first;
		items[0] = last;
		this.#came[0] = lastCame;
		for (let at = 0; ; ) {
			const left = 2 * at + 1;
			if (left >= items.length) break;
			const right = left + 1;
			const child = right < items.length && this.#before(right, left) ? right : left;
			if (!this.#before(child, at)) break;
			this.#swap(child, at);
			at = child;
		}
		return first;
	}

	/** Takes every one out, in the order they are due. */
	take(): T[] {
		const taken: T[] = [];
		for (let item = this.shift(); item !== undefined; item = this.shift()) taken.push(item);
		return taken;
	}

	clear(): void {
		this.#items.length = 0;
		this.#came.length = 0;
	}

	#before(a: number, b: number): boolean {
		const da = this.#items[a].due;
		const db = this.#items[b].due;
		return da < db || (da === db && this.#came[a] < this.#came[b]);
	}

	#swap(a: number, b: number): void {
		const items = this.#items;
		const came = this.#came;
		const item = items[a];
		items[a] = items[b];
		items[b] = item;
		const at = came[a];
		came[a] = came[b];
		came[b] = at;
	}
}
