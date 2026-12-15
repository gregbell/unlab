import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import { type MachineName, machineList, parseSessionId } from "./model/index.ts";
import {
	type Attendant,
	button,
	type CellId,
	type Draft,
	download,
	el,
	type KeyedCell,
	menu,
	type NotebookServices,
	notebookEditor,
	type ReviewRequest,
	type RunRecord,
	type VerifyReport,
} from "./ui/index.ts";

export async function openNotebook({ labs }: NotebookServices) {
	const {
		drafts,
		newDraft,
		openFile,
		openUrl,
		readDraft,
		saveDraft,
		title,
		createDocument,
		createResultBook,
		createVerifier,
		createWorkingSession,
		drawResult,
		editor,
		floatingTools,
		reviewText,
		verifySummary,
		verifyText,
	} = await notebookEditor();
	document.title = "Notebook · unLAB";
	const root = el("div", "unlab-notebook"),
		bar = el("header", "notebook-bar"),
		main = el("main", "document"),
		notice = el("div", "notice"),
		paper = el("article"),
		overlay = el("div", "overlay");
	notice.setAttribute("role", "status");
	const verification = el("details", "verification"),
		summary = el("summary"),
		reportText = el("pre");
	verification.hidden = true;
	verification.append(summary, reportText);
	main.append(notice, verification, paper);
	root.append(bar, main, overlay);
	document.body.replaceChildren(root);
	const downloads = el("div");
	main.insertBefore(downloads, paper);
	let draft = newDraft();
	const doc = createDocument(draft.source);
	let view: ReturnType<typeof editor>;
	// A result belongs to its cell wherever the cell goes. One whose cell was deleted stays in the book unseen, for Undo.
	const book = createResultBook();
	const slots = new Map<CellId, HTMLElement>();
	// The marks that each result was last drawn with, to tell when one has to be drawn again.
	const marked = new Map<CellId, string>();
	// The Verify report on show.
	let verified: VerifyReport | undefined;
	let dirty = false,
		timer = 0,
		queue = Promise.resolve(),
		incoming: AbortController | undefined;
	let unlock: (() => void) | undefined;
	const status = el("span", "muted secondary", "Local draft");
	const tell = (text: string) => {
		notice.textContent = text;
	};
	const error = (reason: unknown) => tell(reason instanceof Error ? reason.message : String(reason));
	const tools = floatingTools(overlay, tell);
	const copy = (text: string, copied?: string) =>
		navigator.clipboard.writeText(text).then(
			() => copied && tell(copied),
			() => tell("Copy failed. The browser did not allow access to the clipboard."),
		);
	const mode = matchMedia("(prefers-color-scheme: dark)");
	function theme(value: string) {
		root.dataset.appearance = value === "system" ? (mode.matches ? "mocha" : "latte") : value;
	}
	let appearance = "system";
	try {
		appearance = localStorage.getItem("unlab.notebook.theme") ?? appearance;
	} catch {}
	mode.onchange = () => theme(appearance);
	theme(appearance);
	let restoreSelection: (() => void) | undefined;
	function setTheme(value: string) {
		appearance = value;
		theme(value);
		restoreSelection?.();
		restoreSelection = undefined;
		try {
			localStorage.setItem("unlab.notebook.theme", value);
		} catch {
			tell("Appearance applies to this tab only.");
		}
	}
	const file = button("Untitled", "File menu", files, "file");
	const replaying = () => session.activity.kind === "replay";
	const all = button(
		"Run all",
		"Run all",
		() => (replaying() ? session.stopReplay() : void session.runAll({ fresh: false })),
		"accent",
	);
	const machines = button("", "Machines", () => {
		const current = session.lab;
		if (!current) return;
		menu(
			machines,
			Object.fromEntries(
				Object.keys(current.store.state.sessions).map((id) => [
					id,
					() => tools.show(current, id, parseSessionId(id)?.session),
				]),
			),
		);
	});
	const more = button("•••", "More options", options);
	// Blurring the editor replaces text nodes with highlighted or rendered Markdown.
	// Keep character offsets across the appearance menu instead of a live DOM range.
	paper.addEventListener(
		"blur",
		(event) => {
			restoreSelection = undefined;
			const field = event.target;
			const selection = document.getSelection();
			if (
				event.relatedTarget !== more ||
				!(field instanceof HTMLElement) ||
				!field.isContentEditable ||
				!selection?.rangeCount
			)
				return;
			const range = selection.getRangeAt(0);
			if (!field.contains(range.commonAncestorContainer)) return;
			const prefix = range.cloneRange();
			prefix.selectNodeContents(field);
			prefix.setEnd(range.startContainer, range.startOffset);
			const start = prefix.toString().length;
			const end = start + range.toString().length;
			const scroll = main.scrollTop;
			restoreSelection = () => {
				if (!field.isConnected) return;
				field.focus({ preventScroll: true });
				const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
				const restored = document.createRange();
				let offset = 0;
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					const next = offset + (node.textContent?.length ?? 0);
					if (start >= offset && start <= next) restored.setStart(node, start - offset);
					if (end <= next) {
						restored.setEnd(node, end - offset);
						selection.removeAllRanges();
						selection.addRange(restored);
						break;
					}
					offset = next;
				}
				main.scrollTop = scroll;
			};
		},
		true,
	);
	const brand = el("span", "brand");
	brand.setAttribute("aria-label", "unLAB");
	brand.setAttribute("role", "img");
	brand.innerHTML =
		'<svg viewBox="0 0 28 28" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 10v5a9 9 0 0 0 18 0v-5" stroke="var(--accent)" stroke-width="2.6"/><path d="M2 3h6v7H2zM20 3h6v7h-6zM4 3v3m2-3v3m16-3v3m2-3v3"/></svg>';
	bar.append(brand, file, status, el("span", "space"), machines, all, more);
	function update() {
		const filename = draft.origin.startsWith("File · ") ? draft.origin.slice(7) : title(draft.source);
		file.textContent = `${filename}  ⌄`;
		file.title = draft.origin || filename;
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
				history.replaceState(null, "", `/notebook?draft=${draft.id}`);
				dirty = !same;
				if (same) status.textContent = "Saved";
				if (saved.id !== snapshot.id) {
					await guard(saved.id);
					tell("Another tab saved changes. Your edits are in a separate copy.");
				}
			} catch {
				status.textContent = "Save failed";
				tell("Local save failed. Export Markdown now to keep your changes.");
			}
		});
		return queue;
	}
	/** Hold the Web Lock of the draft this tab edits, then let go of the one it held. False while another tab holds it. */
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
	function save(source: string) {
		draft = { ...draft, source };
		dirty = true;
		status.textContent = "Saving…";
		clearTimeout(timer);
		timer = window.setTimeout(flush, 250);
		update();
	}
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
	doc.subscribe(({ structural }) => {
		// The editor draws every block again and fills these as it does.
		if (structural) slots.clear();
		save(doc.source);
		if (verified) summary.textContent = verifySummary(verified, doc.source !== verified.plan.source);
	});
	/** Opens the draft in the editor. */
	function render() {
		slots.clear();
		doc.load(draft.source);
		view = editor(paper, doc, {
			targets: () => Object.keys(session.lab?.store.state.sessions ?? {}),
			hue: (name) => session.lab?.store.state.machines[name as MachineName]?.hue ?? null,
			run: (cell, advance) => void manual(cell, advance),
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
	async function replace(next: Draft) {
		if ((session.lab || dirty) && !confirm("Replace this document and discard its running machines?")) return;
		await flush();
		if (dirty && !confirm("Local save failed. Discard unsaved edits?")) return;
		verifier.cancel();
		await session.restart();
		unlock?.();
		unlock = undefined;
		verified = undefined;
		verification.hidden = true;
		reportText.textContent = "";
		tell("");
		draft = next;
		if (!(await guard(next.id))) {
			draft = newDraft(next.source, next.origin);
			await guard(draft.id);
			tell("This draft is open elsewhere. Editing an independent copy.");
		}
		render();
		status.textContent = draft.revision ? "Saved" : "Local draft";
		if (draft.revision) history.replaceState(null, "", `/notebook?draft=${draft.id}`);
		else if (draft.source || draft.origin) {
			save(draft.source);
			await flush();
		} else history.replaceState(null, "", "/notebook");
		if (!draft.source) paper.querySelector<HTMLElement>(".prose")?.focus();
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
				if (d.id !== draft.id) actions[`${i + 1} · ${title(d.source)}`] = () => replace(d);
		} catch {
			tell("Local drafts are unavailable.");
		}
		menu(file, actions);
	}
	function options() {
		const batch = replaying();
		const { lab } = session;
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
			"System appearance": () => setTheme("system"),
			Latte: () => setTheme("latte"),
			Mocha: () => setTheme("mocha"),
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
	async function review(request: ReviewRequest) {
		const message = reviewText(request);
		if (message.length < 1200) return confirm(message);
		// Native confirmation text can be truncated. Keep long reviews fully scrollable.
		const panel = el("dialog", "review");
		const answer = Promise.withResolvers<boolean>();
		panel.append(
			el("h2", "", "Review commands"),
			el("pre", "", message),
			button("Cancel", "Cancel", () => panel.close()),
			button("Run", "Run reviewed commands", () => panel.close("run"), "accent"),
		);
		panel.onclose = () => {
			answer.resolve(panel.returnValue === "run");
			panel.remove();
		};
		root.append(panel);
		panel.showModal();
		return answer.promise;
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
	const attendant: Attendant = {
		confirm: (question) => confirm(question),
		show(terminal) {
			const { lab } = session;
			if (lab) tools.show(lab, terminal ?? "Packets", terminal);
		},
	};
	/** Settles what has yet to be saved. */
	const saved = async () => {
		if (dirty) await flush();
		return draft.revision;
	};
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
		attendant,
		origin: () => draft.origin,
		tell,
		saved,
		closing() {
			tools.clear();
			downloads.replaceChildren();
		},
	});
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
	/** Runs a cell, then moves on to the next when asked to and the cell passed. */
	async function manual(cell: KeyedCell, advance: boolean) {
		if (!(await session.run(cell)) || !advance) return;
		const inputs = Array.from(paper.querySelectorAll<HTMLElement>(".command pre"));
		const here = slots.get(cell.id)?.parentElement?.querySelector("pre");
		const next =
			inputs[(here ? inputs.indexOf(here) : -1) + 1] ??
			paper.querySelector<HTMLElement>(".paragraph:last-child .prose");
		next?.focus();
	}
	const stopVerify = button("Stop", "Stop verification", () => verifier.cancel());
	const verifier = createVerifier({
		labs,
		document: doc,
		review,
		origin: () => draft.origin,
		tell,
		progress(text) {
			tell(text);
			notice.append(stopVerify);
		},
		saved,
	});
	verifier.subscribe(() => {
		if (!verifier.running) return;
		verified = undefined;
		verification.hidden = true;
	});
	async function verify() {
		const { id } = draft;
		const report = await verifier.start();
		// A report of a document that has since been replaced is of no use here.
		if (!report || id !== draft.id) return;
		const earlier = doc.source !== report.plan.source;
		const text = verifyText(report, earlier);
		verified = report;
		verification.hidden = false;
		summary.textContent = verifySummary(report, earlier);
		reportText.textContent = text;
		tell(text);
	}
	window.addEventListener("pagehide", () => {
		incoming?.abort();
		verifier.cancel();
		unlock?.();
		void session.restart();
	});
	window.addEventListener("beforeunload", (e) => {
		if (dirty || session.lab) {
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
