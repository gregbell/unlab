/** A switch that looped frames come into: one on a loop of cables, or one that such a loop reaches. */
export interface StormReading {
	readonly since: number;
	/** Looped frames a second, as they came in over the last second. */
	readonly rate: number;
	/** Looped frames that came in since it began. */
	readonly looped: number;
	/** Frames it did not put on a cable since it began, because as many as the lab lets wait there were waiting. */
	readonly dropped: number;
}

/** A storm is over when no looped frame has come in for this long. */
export const STORM_QUIET_MS = 100;
const RATE_BUCKETS = 10;
const RATE_BUCKET_MS = 1000 / RATE_BUCKETS;
/** The tenths of the second before the one that `now` is in, and that one. */
const RATE_SLOTS = RATE_BUCKETS + 1;

/** One switch's storm, from the first looped frame that came into it. */
export class Storm {
	readonly since: number;
	/** Those that looped frames came in. */
	readonly vlans = new Set<number>();
	looped = 0;
	dropped = 0;
	/** Looped frames in the tenth of a second that the newest are in, and in each of the ten before it. */
	readonly #recent = new Uint32Array(RATE_SLOTS);
	#tenth: number;

	/** `since` is when the first looped frame was due. */
	constructor(since: number, now: number) {
		this.since = since;
		this.#tenth = Math.floor(now / RATE_BUCKET_MS);
	}

	/** A looped frame that was due at `due` has come in, in the VLAN. */
	count(vlan: number, now: number, due: number): void {
		this.vlans.add(vlan);
		this.#roll(now);
		const tenth = Math.floor(due / RATE_BUCKET_MS);
		if (due >= this.since && this.#tenth - tenth < RATE_SLOTS) this.#recent[tenth % RATE_SLOTS]++;
		this.looped++;
	}

	/**
	 * The rate is of the whole tenths of the last second that the storm has had. A
	 * tenth holds the frames that were due in it, wherever the page got to carry
	 * them, so a paced stream reads as its pace and no more. A storm younger than
	 * a whole tenth has its frames so far, over a tenth.
	 */
	reading(now: number): StormReading {
		this.#roll(now);
		const tenths = Math.min(RATE_BUCKETS, this.#tenth - Math.floor(this.since / RATE_BUCKET_MS));
		const newest = this.#recent[this.#tenth % RATE_SLOTS];
		let counted = newest;
		if (tenths > 0) {
			counted = -newest;
			for (const frames of this.#recent) counted += frames;
		}
		const rate = Math.round((counted * 1000) / (Math.max(1, tenths) * RATE_BUCKET_MS));
		return { since: this.since, rate, looped: this.looped, dropped: this.dropped };
	}

	/** Leaves only the tenth of a second that `now` is in, and the whole tenths of the second before it. */
	#roll(now: number): void {
		const tenth = Math.floor(now / RATE_BUCKET_MS);
		const passed = Math.min(RATE_SLOTS, tenth - this.#tenth);
		for (let i = 1; i <= passed; i++) this.#recent[(this.#tenth + i) % RATE_SLOTS] = 0;
		if (passed > 0) this.#tenth = tenth;
	}
}
