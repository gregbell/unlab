import { createCaptureLog, followLab } from "./capture/index.ts";
import { createCommandService, createRegistry, VERBS } from "./commands/index.ts";
import {
	clockHz,
	createStore,
	initialState,
	type Store,
	selectNames,
	severalNics,
	switchLabel,
} from "./model/index.ts";
import {
	createRuntime,
	type DistroManifest,
	NotRun,
	reclaimTemporaryDisks,
	reserveTemporaryDisks,
} from "./runtime/index.ts";
import type { LabEvents, LabId, NotebookLab, NotebookServices, ShellOutcome, ShellRequest } from "./ui/index.ts";

/** The manifest as it is fetched. A local mirror may leave out what only names the build. */
interface Manifest extends DistroManifest {
	readonly unkernel?: string;
	readonly distros: readonly (DistroManifest["distros"][number] & { readonly image?: string })[];
}

/** The labs of the Notebook page: each has a store, a runtime, a command registry and temporary disks of its own. */
export function notebookServices(load: () => Promise<Manifest>): NotebookServices {
	return {
		labs: {
			open: async (events) => createNotebookLab(await load(), events),
			async environment() {
				const manifest = await load();
				return {
					kernel: manifest.kernel.name,
					unkernel: manifest.unkernel ?? "local",
					images: manifest.distros.map((d) => d.image ?? d.name),
				};
			},
		},
	};
}

async function createNotebookLab(manifest: DistroManifest, events?: LabEvents): Promise<NotebookLab> {
	await reclaimTemporaryDisks();
	const disks = await reserveTemporaryDisks();
	const lifetime = new AbortController();
	let runtime: ReturnType<typeof createRuntime> | undefined;
	let unsubscribe: (() => void) | undefined;
	let closing: Promise<void> | undefined;
	async function close() {
		lifetime.abort();
		unsubscribe?.();
		try {
			await runtime?.shutdown();
		} finally {
			await disks.dispose();
		}
	}
	function dispose() {
		closing ??= close();
		return closing;
	}
	try {
		const start = performance.now();
		const now = () => performance.now() - start;
		const schedule = (fn: () => void) =>
			queueMicrotask(() => {
				if (!lifetime.signal.aborted) fn();
			});
		const store: Store = createStore(
			initialState(
				manifest.distros.map((d) => ({ name: d.name, label: d.name })),
				{ width: innerWidth, height: innerHeight },
			),
			(effect) => runtime?.run(effect),
			schedule,
		);
		const capture = createCaptureLog({
			schedule,
			now,
			names: () => selectNames(store.state),
			rowNames: {
				severalNics: (machine) => severalNics(store.state, machine),
				switchLabel: (on) => switchLabel(store.state, on),
			},
		});
		const announce = (message: string) => events?.announce(message);
		const engine = createRuntime({ store, capture, manifest, announce, now, scope: disks.id });
		runtime = engine;
		engine.run({ type: "clock", hz: clockHz(store.state) });
		unsubscribe = followLab(capture, store);
		const registry = createRegistry(
			{
				state: () => store.state,
				dispatch: (event) => {
					lifetime.signal.throwIfAborted();
					return store.dispatchCommand(event);
				},
				until: (predicate, signal) => store.until(predicate, AbortSignal.any([signal, lifetime.signal])),
				now,
				carried: engine.reads.carried,
				switches: { ...engine.reads, now },
				capture,
				exec: { inject: (session, body, _source, signal) => engine.block({ session, body, language: "sh", signal }) },
				files: engine.files,
				download(name, mime, bytes) {
					events?.download(name, mime, bytes);
				},
				offersDownloads: true,
				async openExercise() {
					throw new Error("Open exercises on the desktop.");
				},
			},
			VERBS,
		);
		const commands = createCommandService({ registry, store });
		/** Runs a shell cell. Where a failure fell, before or after its line was typed, says what it means. */
		async function shell({ submitted, ...request }: ShellRequest): Promise<ShellOutcome> {
			let sent = false;
			const onSubmitted = () => {
				sent = true;
				submitted();
			};
			try {
				const { exitCode, output, truncated, generation } = await engine.block({ ...request, onSubmitted });
				return { kind: "exited", exit: exitCode, output, truncated, generation };
			} catch (error) {
				if (!sent && request.signal.aborted) return { kind: "withdrawn" };
				const reason = error instanceof Error ? error.message : String(error);
				return sent && !(error instanceof NotRun) ? { kind: "lost", reason } : { kind: "refused", reason };
			}
		}
		return {
			id: disks.id as LabId,
			lifetime: lifetime.signal,
			store,
			commands,
			capture,
			now,
			terminal: (session) => engine.screens.get(session),
			shell,
			shellGeneration: (session) => engine.shellGeneration(session),
			reserveInput() {
				try {
					return { release: engine.reserveInput() };
				} catch (error) {
					return { refused: error instanceof Error ? error.message : String(error) };
				}
			},
			dispose,
		};
	} catch (error) {
		await dispose();
		throw error;
	}
}
