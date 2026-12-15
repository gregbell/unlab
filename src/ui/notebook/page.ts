import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import { type MachineName, machineList, parseSessionId } from "../../model/index.ts";
import { download } from "../base/download.ts";
import { createAppearance } from "./appearance.ts";
import { createAutosave } from "./autosave.ts";
import { type CellId, createDocument, type KeyedCell } from "./document.ts";
import { button, el, menu } from "./dom.ts";
import { type Draft, drafts, newDraft, openFile, openUrl, readDraft, title } from "./draft.ts";
import { editor } from "./editor.ts";
import type { NotebookServices } from "./lab.ts";
import { drawResult } from "./result-view.ts";
import { createResultBook, type RunRecord } from "./results.ts";
import { dialogReviewer } from "./review.ts";
import { createWorkingSession } from "./session.ts";
import { createVerifier, verificationPanel } from "./verify.ts";
import { floatingTools } from "./windows.ts";

/** Opens the Notebook in `host`, on the draft or the URL that the address names, or on a new draft. */
export async function openNotebookPage(host: HTMLElement, { labs }: NotebookServices) {
	document.title = "Notebook · unLAB";
	const root = el("div", "unlab-notebook"),
		bar = el("header", "notebook-bar"),
		main = el("main", "document"),
		notice = el("div", "notice"),
		downloads = el("div"),
		paper = el("article"),
		overlay = el("div", "overlay");
	notice.setAttribute("role", "status");
	const tell = (text: string) => {
		notice.textContent = text;
	};
	const error = (reason: unknown) => tell(reason instanceof Error ? reason.message : String(reason));
	const copy = (text: string, copied?: string) =>
		navigator.clipboard.writeText(text).then(
			() => copied && tell(copied),
			() => tell("Copy failed. The browser did not allow access to the clipboard."),
		);

	const autosave = createAutosave(tell);
	const doc = createDocument(autosave.draft.source);
	// A result belongs to its cell wherever the cell goes. One whose cell was deleted stays in the book unseen, for Undo.
	const book = createResultBook();
	const panel = verificationPanel(doc);
	const tools = floatingTools(overlay, tell);
	main.append(notice, panel.node, downloads, paper);
	root.append(bar, main, overlay);
	host.replaceChildren(root);

	const saved = async () => {
		if (autosave.dirty) await autosave.flush();
		return autosave.draft.revision;
	};
	const origin = () => autosave.draft.origin;
	const review = dialogReviewer(root);
	const session = createWorkingSession({
		labs,
		document: doc,
		book,
		review,
		events: {
			announce: tell,
			download(name, mime, bytes) {
				const save = button(`Download ${name}`, `Download ${name}`, () => {
					download(name, mime, bytes);
					save.remove();
				});
				downloads.append(save);
			},
		},
		attendant: {
			confirm: (question) => confirm(question),
			show(terminal) {
				const { lab } = session;
				if (lab) tools.show(lab, terminal ?? "Packets", terminal);
			},
		},
		origin,
		tell,
		saved,
		closing() {
			tools.clear();
			downloads.replaceChildren();
		},
	});
	const stopVerify = button("Stop", "Stop verification", () => verifier.cancel());
	const verifier = createVerifier({
		labs,
		document: doc,
		review,
		origin,
		tell,
		progress(text) {
			tell(text);
			notice.append(stopVerify);
		},
		saved,
	});
	verifier.subscribe(() => {
		if (verifier.running) panel.hide();
	});
	// Counts the drafts that the editor has opened, to tell when one was replaced while something waited.
	let opened = 0;
	async function verify() {
		const mine = opened;
		const report = await verifier.start();
		// A report of a document that has since been replaced is of no use here.
		if (report && mine === opened) tell(panel.show(report));
	}

	const replaying = () => session.activity.kind === "replay";
	const status = el("span", "muted secondary", autosave.status);
	const file = button("Untitled", "File menu", files, "file");
	const all = button(
		"Run all",
		"Run all",
		() => (replaying() ? session.stopReplay() : void session.runAll({ fresh: false })),
		"accent",
	);
	const machines = button("", "Machines", () => {
		const { lab } = session;
		if (!lab) return;
		menu(
			machines,
			Object.fromEntries(
				Object.keys(lab.store.state.sessions).map((id) => [id, () => tools.show(lab, id, parseSessionId(id)?.session)]),
			),
		);
	});
	const more = button("•••", "More options", options);
	const appearance = createAppearance({ root, paper, scroller: main, opener: more, tell });
	const brand = el("span", "brand");
	brand.setAttribute("aria-label", "unLAB");
	brand.setAttribute("role", "img");
	brand.innerHTML =
		'<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 10v5a9 9 0 0 0 18 0v-5" stroke="var(--accent)" stroke-width="2.6"/><path d="M2 3h6v7H2zM20 3h6v7h-6zM4 3v3m2-3v3m16-3v3m2-3v3"/></svg>';
	bar.append(brand, file, status, el("span", "space"), machines, all, more);
	/** Draws the header from the draft, the document and the session as they are. */
	function update() {
		const { draft } = autosave;
		const filename = draft.origin.startsWith("File · ") ? draft.origin.slice(7) : title(draft.source);
		file.textContent = `${filename}  ⌄`;
		file.title = draft.origin || filename;
		status.textContent = autosave.status;
		const count = session.lab ? machineList(session.lab.store.state).length : 0;
		machines.hidden = !count;
		machines.textContent = `● ${count} machine${count === 1 ? "" : "s"}`;
		machines.className = "machines";
		const batch = replaying();
		all.classList.toggle("play", !batch);
		all.hidden = !batch && !doc.cells().some((c) => c.kind === "run");
		all.textContent = batch ? "■ Stop" : "Run all";
		all.setAttribute("aria-label", batch ? "Stop" : "Run all");
		// A replay runs the document as it was reviewed, so no other is opened under it.
		file.disabled = batch;
		if (batch) paper.setAttribute("aria-busy", "true");
		else paper.removeAttribute("aria-busy");
	}
	autosave.subscribe(update);

	// Where the editor wants each cell's result drawn.
	const slots = new Map<CellId, HTMLElement>();
	// The marks that each result was last drawn with, to tell when one has to be drawn again.
	const marked = new Map<CellId, string>();
	/** The marks on a result. None is kept with it: each is read from the document and the lab as they are. */
	function flagsOf(run: RunRecord) {
		const { session: shell, generation } = run;
		const { lab } = session;
		const here = lab?.id === run.lab ? lab : undefined;
		return {
			edited: run.source !== doc.text(run.cell),
			sessionGone: Boolean(here && shell && generation && generation !== here.shellGeneration(shell)),
			earlierState: run.earlierState || !here,
		};
	}
	function showResult(node: HTMLElement, { id }: KeyedCell) {
		slots.set(id, node);
		const result = book.get(id);
		if (!result) {
			marked.delete(id);
			node.replaceChildren();
			return;
		}
		const flags = flagsOf(result.latest);
		marked.set(id, JSON.stringify(flags));
		drawResult(node, result, flags, {
			tell,
			copy,
			interrupt: () => session.interrupt(id),
			packets(run) {
				const { lab } = session;
				if (lab && run.lab === lab.id)
					tools.show(lab, `Packets · ${run.start.toFixed(0)} ms`, undefined, [run.start, run.end]);
				else tell("This capture has expired.");
			},
			clear: () => book.clear(id),
		});
	}
	function refresh(id: CellId) {
		const node = slots.get(id),
			cell = doc.cell(id);
		if (node && cell) showResult(node, cell);
	}
	book.subscribe(refresh);
	/** Draws again the results whose marks are no longer the ones they were drawn with. */
	function remark() {
		for (const id of slots.keys()) {
			const result = book.get(id);
			if (result && JSON.stringify(flagsOf(result.latest)) !== marked.get(id)) refresh(id);
		}
	}

	let view: ReturnType<typeof editor>;
	doc.subscribe(({ structural }) => {
		// The editor draws every block again and fills these as it does.
		if (structural) slots.clear();
		autosave.changed(doc.source);
	});
	/** Opens the draft in the editor. */
	function render() {
		opened++;
		slots.clear();
		doc.load(autosave.draft.source);
		view = editor(paper, doc, {
			targets: () => Object.keys(session.lab?.store.state.sessions ?? {}),
			hue: (name) => session.lab?.store.state.machines[name as MachineName]?.hue ?? null,
			run: (cell, advance) => void run(cell, advance),
			terminal: (cell) => {
				const { lab } = session;
				if (!cell.session || !lab) return tell("Start the target machine first.");
				try {
					tools.show(lab, cell.session, cell.session);
				} catch (e) {
					error(e);
				}
			},
			result: showResult,
		});
		update();
	}
	/** Runs a cell, then moves on to the next when asked to and the cell passed. */
	async function run(cell: KeyedCell, advance: boolean) {
		if (!(await session.run(cell)) || !advance) return;
		const inputs = Array.from(paper.querySelectorAll<HTMLElement>(".command pre"));
		const here = slots.get(cell.id)?.parentElement?.querySelector("pre");
		const next =
			inputs[(here ? inputs.indexOf(here) : -1) + 1] ??
			paper.querySelector<HTMLElement>(".paragraph:last-child .prose");
		next?.focus();
	}

	let colored = "";
	/** Draws the machine names again when the lab gained or lost a machine. */
	function recolor() {
		const { lab } = session;
		const now = lab
			? machineList(lab.store.state)
					.map((m) => `${m.name} ${m.hue}`)
					.join()
			: "";
		if (now === colored) return;
		colored = now;
		view.recolor();
	}
	// The lab whose machines the names are colored for.
	let watched = session.lab;
	let unwatch: (() => void) | undefined;
	session.subscribe(() => {
		if (session.lab !== watched) {
			unwatch?.();
			watched = session.lab;
			unwatch = watched?.store.subscribe(recolor);
			recolor();
		}
		remark();
		update();
	});
	overlay.addEventListener(
		"keydown",
		(e) => {
			if (e.key === "Enter" && (e.target as Element).closest(".terminal")) session.typed();
		},
		true,
	);

	let incoming: AbortController | undefined;
	async function replace(next: Draft) {
		if ((session.lab || autosave.dirty) && !confirm("Replace this document and discard its running machines?")) return;
		// The reader has left this document. What was typed in it from here on would be saved nowhere.
		paper.inert = true;
		try {
			await autosave.flush();
			if (autosave.dirty && !confirm("Local save failed. Discard unsaved edits?")) return;
			verifier.cancel();
			await session.restart();
			panel.hide();
			tell("");
			const copied = await autosave.adopt(next);
			if (copied) tell(copied);
			render();
		} finally {
			paper.inert = false;
		}
		await autosave.settle();
		if (!autosave.draft.source) paper.querySelector<HTMLElement>(".prose")?.focus();
	}
	async function remote(url: string) {
		incoming?.abort();
		const controller = new AbortController();
		incoming = controller;
		tell(`Opening ${url}`);
		try {
			const next = await openUrl(url, controller.signal);
			if (!controller.signal.aborted) await replace(next);
		} catch (e) {
			if (!controller.signal.aborted) error(e);
		}
	}
	function files() {
		incoming?.abort();
		const actions: Record<string, () => unknown> = {
			New: () => replace(newDraft()),
			"Open Markdown…": () => {
				const input = el("input");
				input.type = "file";
				input.accept = ".md,.markdown,text/markdown";
				input.onchange = () => {
					const f = input.files?.[0];
					if (f) void openFile(f, `File · ${f.name}`).then(replace).catch(error);
				};
				input.click();
			},
			"Open URL…": () => {
				const url = prompt("HTTPS Markdown URL");
				if (url) void remote(url);
			},
		};
		try {
			for (const [i, d] of drafts().slice(0, 8).entries())
				if (d.id !== autosave.draft.id) actions[`${i + 1} · ${title(d.source)}`] = () => replace(d);
		} catch {
			tell("Local drafts are unavailable.");
		}
		menu(file, actions);
	}
	function options() {
		const batch = replaying();
		const { lab } = session;
		const { draft } = autosave;
		menu(more, {
			[verifier.running ? "Cancel Verify" : "Verify"]: () => (verifier.running ? verifier.cancel() : verify()),
			"Export Markdown": () =>
				download(`${title(draft.source)}.unlab.md`, "text/markdown", new TextEncoder().encode(draft.source)),
			...(draft.origin.startsWith("https:")
				? {
						"Copy share link": () =>
							copy(
								`${location.origin}/notebook?url=${encodeURIComponent(draft.origin)}`,
								"Link copied. It opens the remote file and excludes local edits.",
							),
					}
				: {}),
			Topology: () => (lab ? tools.show(lab, "Topology") : tell("Start a machine first.")),
			"Packet capture": () => (lab ? tools.show(lab, "Packets") : tell("Start a machine first.")),
			...(batch ? {} : { Undo: () => view.undo() }),
			"System appearance": () => appearance.set("system"),
			Latte: () => appearance.set("latte"),
			Mocha: () => appearance.set("mocha"),
			...(batch
				? {}
				: {
						"Restart lab": async () => {
							if (confirm("Discard all machines, files and shell state?")) {
								await session.restart();
								view.draw();
							}
						},
						"Restart and run all": () => session.runAll({ fresh: true }),
					}),
		});
	}

	window.addEventListener("pagehide", () => {
		incoming?.abort();
		verifier.cancel();
		autosave.release();
		void session.restart();
	});
	window.addEventListener("beforeunload", (e) => {
		if (autosave.dirty || session.lab) {
			e.preventDefault();
			e.returnValue = true;
		}
	});
	const params = new URLSearchParams(location.search);
	const id = params.get("draft"),
		url = params.get("url");
	render();
	if (id !== null && url !== null) return tell("Choose either a local draft or a URL.");
	if (url !== null) await remote(url);
	else
		try {
			await replace(id === null ? newDraft() : readDraft(id));
		} catch (e) {
			error(e);
		}
}
