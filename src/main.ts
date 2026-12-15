// The composition root: the one module that sees every layer. It builds the
// store, the runtime and the command service, binds them, and mounts the app.
import "@wterm/dom/css";
import "./ui/index.ts";

import { detectModelContext, startAgent } from "./agent/index.ts";
import { createCaptureLog, followLab } from "./capture/index.ts";
import { type CommandDeps, createCommandService, createRegistry, VERBS } from "./commands/index.ts";
import { browserDeps, linkAsked, startLink } from "./link/index.ts";
import {
	clockHz,
	createStore,
	type Effect,
	type ImageInfo,
	initialState,
	restoreWorkspace,
	type Store,
	selectNames,
	severalNics,
	switchLabel,
	unusedDiskSets,
	workspaceSaver,
} from "./model/index.ts";
import { createRuntime, type DistroManifest, type Engine, startTailcat, sweepDisks } from "./runtime/index.ts";
import {
	type AppServices,
	createShareService,
	download,
	exerciseReader,
	notebookPage,
	type TerminalHost,
} from "./ui/index.ts";

interface Manifest extends DistroManifest {
	readonly distros: readonly {
		readonly name: string;
		readonly file: string;
		readonly size: number;
		readonly image: string;
	}[];
}

/** `alpine-3.24.4-0efe…` reads `alpine 3.24`. */
function imageLabel(name: string, image: string): string {
	const version = /^[a-z]+-(\d+(?:\.\d+)?)/.exec(image)?.[1];
	return version ? `${name} ${version}` : name;
}

/**
 * Once per animation frame, or on the next task while the tab is hidden:
 * requestAnimationFrame stops in a background tab, and an agent driving the
 * lab from elsewhere must still see its calls settle.
 */
function frameScheduler(): (fn: () => void) => void {
	const channel = new MessageChannel();
	const queued: (() => void)[] = [];
	channel.port1.onmessage = () => {
		for (const fn of queued.splice(0)) fn();
	};
	return (fn) => {
		if (document.hidden) {
			queued.push(fn);
			channel.port2.postMessage(null);
		} else {
			requestAnimationFrame(fn);
		}
	};
}

/** What acts on a guest or its disks. The lab must come back from a reload knowing that it had been asked. */
const RECORDED: Readonly<Record<Effect["type"], boolean>> = {
	"vm/boot": true,
	"vm/stop": true,
	"disks/delete": true,
	"checkpoint/save": true,
	"checkpoint/restore": true,
	"port/attach": false,
	"port/detach": false,
	"switch/remove": false,
	"link/set": false,
	"capture/dead-cable": false,
	"cable/attach": false,
	"cable/detach": false,
	"cable/link": false,
	"port/vlan": false,
	"port/conditions": false,
	"switch/stp": false,
	"switch/priority": false,
	"port/cost": false,
	"pty/open": false,
	"pty/close": false,
	"screen/create": false,
	"screen/dispose": false,
	"screen/note": false,
	"hosts/publish": false,
	"capture/clear": false,
	announce: false,
	clock: false,
};

async function loadManifest(): Promise<Manifest> {
	const res = await fetch("distros/distros.json");
	if (!res.ok) throw new Error("No mirrored images. Run: npm run distros alpine");
	return (await res.json()) as Manifest;
}

/** A lab the CLI opened says so to the one that is open already. */
const HAND_OVER = "unlab.cli";

async function main(): Promise<void> {
	const manifest = await loadManifest();
	const images: ImageInfo[] = manifest.distros.map((d) => ({ name: d.name, label: imageLabel(d.name, d.image) }));
	const started = performance.now();
	const now = () => performance.now() - started;
	const schedule = frameScheduler();

	const app = document.createElement("unlab-app");
	const capture = createCaptureLog({
		schedule,
		now,
		names: () => selectNames(store.state),
		rowNames: {
			severalNics: (machine) => severalNics(store.state, machine),
			switchLabel: (on) => switchLabel(store.state, on),
		},
	});
	let runtime: Engine | undefined;
	const key = "unlab.workspace.v1";
	const restored = restoreWorkspace(
		initialState(images, { width: window.innerWidth - 232, height: window.innerHeight - 300 }),
		localStorage.getItem(key),
	);
	await sweepDisks(unusedDiskSets(restored.state));
	const store: Store = createStore(
		restored.state,
		(effect: Effect) => {
			// Before anything is done that a reload could cut short.
			if (RECORDED[effect.type]) save();
			runtime?.run(effect);
		},
		schedule,
	);
	let saved = localStorage.getItem(key);
	const workspace = workspaceSaver();
	const save = () => {
		const next = workspace(store.state);
		if (next !== saved) {
			localStorage.setItem(key, next);
			saved = next;
		}
	};
	store.subscribe(save);
	runtime = createRuntime({
		store,
		capture,
		manifest,
		announce: (text) => app.announce(text),
		now,
	});
	save();
	for (const effect of restored.effects) runtime.run(effect);
	// The model asks for a faster clock while machines boot; at rest it still needs one, or its idea of now never moves.
	runtime.run({ type: "clock", hz: clockHz(store.state) });

	followLab(capture, store);

	const engine = runtime;
	const switches = { ...engine.reads, now };
	let opening: AbortController | undefined;
	async function openExercise(url: string, signal: AbortSignal) {
		opening?.abort();
		opening = new AbortController();
		const request = AbortSignal.any([signal, opening.signal]);
		const { loadExercise, createExerciseExecution } = await exerciseReader();
		const exercise = await loadExercise(url, request);
		request.throwIfAborted();
		const desktop = app.querySelector("unlab-desktop");
		if (!desktop) throw new Error("The lab desktop is closed.");
		desktop.showExercise(exercise, {
			...createExerciseExecution(deps, registry, engine.exerciseShell),
			openExercise: async (href, signal) => {
				await openExercise(href, signal);
			},
		});
		return exercise;
	}
	const deps: CommandDeps = {
		state: () => store.state,
		dispatch: (event) => store.dispatchCommand(event),
		until: (predicate, signal) => store.until(predicate, signal),
		now,
		carried: engine.reads.carried,
		switches,
		capture,
		download,
		exec: engine.exec,
		files: engine.files,
		openExercise,
	};
	const registry = createRegistry(deps, VERBS);
	const commands = createCommandService({ registry, store });

	const agent = startAgent({
		store,
		registry,
		screens: engine.screens,
		capture,
		modelContext: detectModelContext(document, navigator),
	});

	const link = startLink({
		...browserDeps,
		store,
		registry,
		tools: agent,
		machines: (target) => engine.link(target && { ...target, programs: new URL("ssh/", document.baseURI).href }),
	});
	const share = createShareService(store, (machine, key, onState) =>
		startTailcat({ key, connect: (port) => engine.shareSsh(machine, port), onState }),
	);
	const takeHash = () => {
		const asked = linkAsked(location.hash);
		if (!asked) return;
		history.replaceState(null, "", location.pathname + location.search);
		link.set(true, asked.port);
	};
	takeHash();
	window.addEventListener("hashchange", takeHash);
	const handOver = new BroadcastChannel(HAND_OVER);
	handOver.addEventListener("message", (event: MessageEvent<{ port: number }>) => link.set(true, event.data.port));

	const services: AppServices = {
		store,
		commands,
		capture,
		switch: switches,
		terminals: {
			host(session): TerminalHost | null {
				const screen = engine.screens.get(session);
				if (!screen) return null;
				return {
					mount: (element) => void screen.mount(element),
					setVisible: (visible) => screen.setVisible(visible),
					setFocused: (focused) => screen.setFocused(focused),
					focus: () => screen.setFocused(true),
					marks: () => screen.marks(),
					onRender: (listener) => screen.subscribe(listener),
				};
			},
		},
		agent,
		link: { set: (on) => link.set(on) },
		share,
	};
	app.services = services;
	document.body.append(app);
	const exerciseUrl = new URL(location.href).searchParams.get("exercise");
	if (exerciseUrl !== null) {
		await app.updateComplete;
		await app.querySelector("unlab-desktop")?.updateComplete;
		app.querySelector("unlab-command-bar")?.openExercise(exerciseUrl);
	}
	window.addEventListener("pagehide", () => {
		save();
		share.dispose();
		agent.dispose();
		link.dispose();
		handOver.close();
		engine.dispose();
	});
}

async function openWorkspace(): Promise<void> {
	// The page finds its files relative to the site root, where /notebook is and /notebook/ is not.
	if (location.pathname === "/notebook/") history.replaceState(null, "", `/notebook${location.search}${location.hash}`);
	// Reload once under the scoped worker on static hosts without COOP/COEP.
	if (
		import.meta.env.PROD &&
		!crossOriginIsolated &&
		"serviceWorker" in navigator &&
		!navigator.serviceWorker.controller
	) {
		try {
			await navigator.serviceWorker.register("./isolation.js");
			await navigator.serviceWorker.ready;
			location.reload();
			return;
		} catch (error) {
			console.warn("Cross-origin isolation unavailable.", error);
		}
	}
	if (location.pathname === "/notebook") {
		const [{ openNotebookPage }, { notebookServices }] = await Promise.all([
			notebookPage(),
			import("./notebook-lab.ts"),
		]);
		await openNotebookPage(document.body, notebookServices(loadManifest));
		return;
	}
	await navigator.locks.request("unlab.workspace.v1", { ifAvailable: true }, async (lock) => {
		if (!lock) {
			const asked = linkAsked(location.hash);
			if (!asked) throw new Error("This lab is open in another tab. Close that tab and reload to open it here.");
			new BroadcastChannel(HAND_OVER).postMessage(asked);
			throw new Error(
				"This lab is open in another tab, and the CLI links to it there. Go to that tab if your browser asks for permission. You can close this one.",
			);
		}
		await main();
		await new Promise<void>((resolve) => window.addEventListener("pagehide", () => resolve(), { once: true }));
	});
}
window.addEventListener("pageshow", (event) => {
	if (event.persisted) location.reload();
});
void openWorkspace().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	document.body.textContent = message;
	console.error(error);
});
