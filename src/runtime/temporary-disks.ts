const prefix = "kwdisk:nb.";
const lockName = (id: string) => `unlab.notebook.${id}`;

async function remove(id: string) {
	const names = await indexedDB.databases();
	await Promise.all(
		names.map(({ name }) => {
			if (!name?.startsWith(`${prefix}${id}.`)) return undefined;
			return new Promise<void>((resolve, reject) => {
				const request = indexedDB.deleteDatabase(name);
				request.onsuccess = () => resolve();
				request.onerror = () => reject(request.error);
				request.onblocked = () => reject(new Error("Notebook storage is still open."));
			});
		}),
	);
}

/** A crash releases the owner's Web Lock. Never infer ownership from a draft name. */
export async function reclaimTemporaryDisks() {
	const ids = new Set<string>();
	for (const { name } of await indexedDB.databases()) {
		const match = /^kwdisk:nb\.([0-9a-f-]{36})\./.exec(name ?? "");
		if (match) ids.add(match[1]);
	}
	for (const id of ids)
		await navigator.locks.request(lockName(id), { ifAvailable: true }, async (lock) => {
			if (lock) await remove(id);
		});
}

export async function reserveTemporaryDisks() {
	const id = crypto.randomUUID();
	const ready = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const held = navigator.locks.request(lockName(id), async () => {
		ready.resolve();
		await release.promise;
		await remove(id);
	});
	void held.catch(ready.reject);
	await ready.promise;
	return {
		id,
		dispose() {
			release.resolve();
			return held;
		},
	};
}
