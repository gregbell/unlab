import { type Draft, newDraft, saveDraft } from "./draft.ts";

/** The draft that a tab edits: its text as it is typed, whether it is saved, and the lock that keeps other tabs off it. */
export interface Autosave {
	readonly draft: Draft;
	readonly status: "Local draft" | "Saving…" | "Saved" | "Save failed";
	/** The draft has text that is not saved. */
	readonly dirty: boolean;
	/** The source is now this. It is saved a moment after the last change. */
	changed(source: string): void;
	/** Saves now what is not saved, after every save that was already under way. */
	flush(): Promise<void>;
	/**
	 * Takes another draft in place of this one and locks it, and drops the edits of this one that are not saved. Another
	 * tab may hold it: then this tab takes a copy, and the promise resolves with the words that say so.
	 */
	adopt(next: Draft): Promise<string | undefined>;
	/** Puts the adopted draft in the page's address, after saving it when it has content and was never saved. */
	settle(): Promise<void>;
	/** Lets other tabs have the draft. */
	release(): void;
	/** Hears of every change to the draft, to its status and to whether it is saved. */
	subscribe(listener: () => void): () => void;
}

export function createAutosave(tell: (text: string) => void): Autosave {
	let draft = newDraft();
	let status: Autosave["status"] = "Local draft";
	let dirty = false;
	let timer = 0;
	let queue = Promise.resolve();
	let unlock: (() => void) | undefined;
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of [...listeners]) listener();
	};
	const address = (id?: string) => history.replaceState(null, "", id ? `/notebook?draft=${id}` : "/notebook");
	/** Holds the Web Lock of the draft this tab edits, then lets go of the one it held. False while another tab holds it. */
	async function guard(id: string) {
		const held = Promise.withResolvers<boolean>();
		const release = Promise.withResolvers<void>();
		void navigator.locks
			.request(`unlab.draft.${id}`, { ifAvailable: true }, async (lock) => {
				held.resolve(lock !== null);
				if (lock) await release.promise;
			})
			.catch(held.reject);
		if (!(await held.promise)) return false;
		unlock?.();
		unlock = release.resolve;
		return true;
	}
	function flush() {
		clearTimeout(timer);
		queue = queue.then(async () => {
			if (!dirty) return;
			const snapshot = draft;
			try {
				const saved = await saveDraft(snapshot);
				if (draft.id !== snapshot.id) return;
				const same = snapshot.source === draft.source;
				draft = { ...saved, source: draft.source };
				address(draft.id);
				dirty = !same;
				if (same) status = "Saved";
				notify();
				// Another tab saved this draft first, so the save went to a copy.
				if (saved.id !== snapshot.id) {
					await guard(saved.id);
					tell("Another tab saved changes. Your edits are in a separate copy.");
				}
			} catch {
				status = "Save failed";
				notify();
				tell("Local save failed. Export Markdown now to keep your changes.");
			}
		});
		return queue;
	}
	function changed(source: string) {
		draft = { ...draft, source };
		dirty = true;
		status = "Saving…";
		clearTimeout(timer);
		timer = window.setTimeout(flush, 250);
		notify();
	}
	return {
		get draft() {
			return draft;
		},
		get status() {
			return status;
		},
		get dirty() {
			return dirty;
		},
		changed,
		flush,
		adopt(next) {
			// In the save queue, so that no save of the draft it replaces moves the lock while it waits for one.
			const adopted = queue.then(async () => {
				unlock?.();
				unlock = undefined;
				let taken = next;
				let copied: string | undefined;
				if (!(await guard(next.id))) {
					taken = newDraft(next.source, next.origin);
					await guard(taken.id);
					copied = "This draft is open elsewhere. Editing an independent copy.";
				}
				// Edits made until now were to the draft being replaced.
				draft = taken;
				clearTimeout(timer);
				dirty = false;
				status = draft.revision ? "Saved" : "Local draft";
				notify();
				return copied;
			});
			queue = adopted.then(
				() => undefined,
				() => undefined,
			);
			return adopted;
		},
		async settle() {
			if (draft.revision) address(draft.id);
			else if (draft.source || draft.origin) {
				changed(draft.source);
				await flush();
			} else address();
		},
		release() {
			unlock?.();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
