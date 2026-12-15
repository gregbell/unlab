import "./ui/notebook/notebook.css";
import { machineList, parseSessionId } from "./model/index.ts";
import { createNotebookLab, type NotebookLab } from "./notebook-lab.ts";
import { runCell } from "./notebook-run.ts";
import { topology, windows } from "./notebook-windows.ts";
import type { DistroManifest } from "./runtime/index.ts";
import { download } from "./ui/index.ts";
import { button, el, menu } from "./ui/notebook/dom.ts";
import { type Draft, drafts, newDraft, openFile, openUrl, readDraft, saveDraft, title } from "./ui/notebook/draft.ts";
import { editor } from "./ui/notebook/editor.ts";
import { type Cell, parseNotebook } from "./ui/notebook/source.ts";

interface Result {
	source: string;
	output: string;
	status: string;
	details: string;
	start: number;
	end: number;
	lab: string;
	controller?: AbortController;
}
export async function openNotebook(load: () => Promise<DistroManifest>) {
	document.title = "Notebook · unLAB";
	const root = el("div", "unlab-notebook"),
		bar = el("header", "notebook-bar"),
		main = el("main", "document"),
		notice = el("div", "notice"),
		paper = el("article"),
		overlay = el("div", "overlay");
	notice.setAttribute("role", "status");
	main.append(notice, paper);
	root.append(bar, main, overlay);
	document.body.replaceChildren(root);
	const tools = windows(overlay);
	let draft = newDraft(),
		lab: NotebookLab | undefined,
		opening: Promise<NotebookLab> | undefined;
	let view: ReturnType<typeof editor>;
	const results = new Map<number, Result>();
	const slots = new Map<number, HTMLElement>();
	let batch: AbortController | undefined, verify: AbortController | undefined;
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
	function setTheme(value: string) {
		appearance = value;
		theme(value);
		try {
			localStorage.setItem("unlab.notebook.theme", value);
		} catch {
			tell("Appearance applies to this tab only.");
		}
	}
	const file = button("Untitled", "File menu", files, "file");
	const all = button("▶ Run all", "Run all", () => (batch ? batch.abort() : void replay(false)), "accent");
	const machines = button("", "Machines", () => {
		if (!lab) return;
		const current = lab;
		menu(
			machines,
			Object.fromEntries(
				Object.keys(lab.store.state.sessions).map((id) => [
					id,
					() => tools.show(current, id, parseSessionId(id)?.session),
				]),
			),
		);
	});
	const more = button("•••", "More options", options);
	bar.append(el("span", "brand", "unLAB"), file, status, el("span", "space"), machines, all, more);
	function update() {
		file.textContent = `${title(draft.source)} ▾`;
		const count = lab ? machineList(lab.store.state).length : 0;
		machines.hidden = !count;
		machines.textContent = `● ${count} machine${count === 1 ? "" : "s"}`;
		all.hidden = !batch && !parseNotebook(draft.source).some((c) => c.kind === "run");
		all.textContent = batch ? "■ Stop" : "▶ Run all";
		all.setAttribute("aria-label", batch ? "Stop" : "Run all");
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
				if (saved.id !== snapshot.id) tell("Another tab saved changes. Your edits are in a separate copy.");
			} catch {
				status.textContent = "Save failed";
				tell("Local save failed. Export Markdown now to keep your changes.");
			}
		});
		return queue;
	}
	function save(source: string) {
		draft = { ...draft, source };
		dirty = true;
		status.textContent = "Saving…";
		clearTimeout(timer);
		timer = window.setTimeout(flush, 250);
		update();
	}
	function drawResult(i: number, node: HTMLElement, c: Cell) {
		slots.set(i, node);
		node.replaceChildren();
		const r = results.get(i);
		if (!r) return;
		const stale = r.source !== draft.source.slice(c.start, c.end);
		const line = el("div", "result");
		const detail = button(
			r.status === "Passed" ? "✓" : r.controller ? "■" : "!",
			r.controller ? "Interrupt" : "Run details",
			() => (r.controller ? r.controller.abort() : tell(r.details)),
			r.status === "Passed" ? "good" : "error",
		);
		const output = el(
			"pre",
			"",
			[stale ? "Edited" : r.lab !== lab?.id ? "Earlier state" : "", r.status === "Passed" ? "" : r.status, r.output]
				.filter(Boolean)
				.join("\n"),
		);
		const extras = button("•••", "Result actions", () =>
			menu(extras, {
				"Copy output": () => navigator.clipboard.writeText(r.output),
				"Show packets": () => {
					if (lab && r.lab === lab.id)
						tools.show(lab, `Packets · ${r.start.toFixed(0)} ms`, undefined, [r.start, r.end]);
					else tell("This capture has expired.");
				},
				Collapse: () => {
					output.hidden = !output.hidden;
				},
				Clear: () => {
					if (!r.controller) {
						results.delete(i);
						node.replaceChildren();
					}
				},
			}),
		);
		line.append(detail, output, extras);
		node.append(line);
	}
	function refresh(i: number) {
		const node = slots.get(i),
			cell = parseNotebook(draft.source)[i];
		if (node && cell) drawResult(i, node, cell);
	}
	function render() {
		slots.clear();
		view = editor(paper, draft.source, {
			save,
			run: (cell, i, advance) => void manual(cell, i, advance),
			terminal: (cell) => {
				if (!cell.session || !lab) return tell("Start the target machine first.");
				try {
					tools.show(lab, cell.session, cell.session);
				} catch (e) {
					error(e);
				}
			},
			result: drawResult,
			change: (from, to, copy) => {
				const before = new Map(results);
				results.clear();
				for (const [i, r] of before) {
					if (to === null) {
						if (i !== from) results.set(i > from ? i - 1 : i, r);
					} else if (copy) results.set(i >= to ? i + 1 : i, r);
					else results.set(i === from ? to : i === to ? from : i, r);
				}
			},
		});
		update();
	}
	async function reset() {
		batch?.abort();
		for (const r of results.values()) r.controller?.abort();
		tools.clear();
		const previous = lab ?? (await opening?.catch(() => undefined));
		lab = undefined;
		opening = undefined;
		await previous?.dispose();
		update();
	}
	async function replace(next: Draft) {
		if ((lab || dirty) && !confirm("Replace this document and discard its running machines?")) return;
		await flush();
		if (dirty && !confirm("Local save failed. Discard unsaved edits?")) return;
		verify?.abort();
		await reset();
		unlock?.();
		results.clear();
		tell("");
		draft = next;
		const lock = Promise.withResolvers<void>();
		const ready = Promise.withResolvers<void>();
		void navigator.locks
			.request(`unlab.draft.${next.id}`, { ifAvailable: true }, async (owner) => {
				if (!owner) {
					draft = newDraft(next.source, next.origin);
					tell("This draft is open elsewhere. Editing an independent copy.");
				}
				ready.resolve();
				await lock.promise;
			})
			.catch(ready.reject);
		await ready.promise;
		unlock = () => lock.resolve();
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
		menu(more, {
			[verify ? "Cancel Verify" : "Verify"]: () => (verify ? verify.abort() : replay(true)),
			"Export Markdown": () =>
				download(`${title(draft.source)}.unlab.md`, "text/markdown", new TextEncoder().encode(draft.source)),
			...(draft.origin.startsWith("https:")
				? {
						"Copy share link": async () => {
							await navigator.clipboard.writeText(
								`${location.origin}/notebook?url=${encodeURIComponent(draft.origin)}`,
							);
							tell("Link copied. It opens the remote file and excludes local edits.");
						},
					}
				: {}),
			Topology: () => (lab ? tools.show(lab, "Topology") : tell("Start a machine first.")),
			"Packet capture": () => (lab ? tools.show(lab, "Packets") : tell("Start a machine first.")),
			"Undo structural edit": () => view.undo(),
			"System appearance": () => setTheme("system"),
			Latte: () => setTheme("latte"),
			Mocha: () => setTheme("mocha"),
			"Restart lab": async () => {
				if (confirm("Discard all machines, files and shell state?")) {
					await reset();
					view.draw();
				}
			},
			"Restart and run all": () => replay(false, true),
		});
	}
	function review(cells: Cell[], scope: string) {
		const imported = draft.origin;
		if (!imported && lab && scope === "Run cell") return true;
		const code = cells
			.filter((c) => c.kind === "run")
			.map((c) => `${c.info}\n${c.code}`)
			.join("\n\n");
		const ignored = cells.filter((c) => c.kind === "example").map((c) => c.info || "example");
		const message = [
			scope,
			imported || "Local document",
			"Machines can contact each other and use the package gateway. Reload discards guest files and shell state. CLI, SSH sharing and general forwarding are disabled.",
			`${cells.filter((c) => c.kind === "run").length} runnable · Ignored: ${ignored.join(", ") || "none"}`,
			code,
		].join("\n\n");
		return confirm(message);
	}
	async function working() {
		opening ??= load()
			.then((manifest) => createNotebookLab(manifest, tell))
			.catch((e) => {
				opening = undefined;
				throw e;
			});
		lab = await opening;
		return lab;
	}
	async function execute(current: NotebookLab, cell: Cell, i: number, controller: AbortController) {
		const r: Result = {
			lab: current.id,
			source: draft.source.slice(cell.start, cell.end),
			status: "Running",
			output: "",
			details: "",
			start: current.now(),
			end: 0,
			controller,
		};
		results.set(i, r);
		refresh(i);
		try {
			const response = await runCell(current, cell, controller.signal, (text) => {
				r.output = text;
				refresh(i);
			});
			controller.signal.throwIfAborted();
			r.status = response.exitCode === 0 ? "Passed" : "Failed";
			r.output = response.output + (response.truncated ? "\nOutput truncated" : "");
			if (cell.language === "unlab" && cell.code.split("\n").some((l) => l.trim() === "topology"))
				r.output += `\n${topology(current)}`;
			r.details = `${cell.session ?? cell.info} · ${r.status} · exit ${response.exitCode}`;
			return response.exitCode === 0;
		} catch (e) {
			r.status = controller.signal.aborted ? "Interrupted" : "Blocked";
			r.output = e instanceof Error ? e.message : String(e);
			r.details = r.output;
			return false;
		} finally {
			r.end = current.now();
			r.details += ` · ${Math.round(r.end - r.start)} ms`;
			r.controller = undefined;
			refresh(i);
			update();
		}
	}
	const manualRuns = new Set<AbortController>();
	async function manual(c: Cell, i: number, advance: boolean) {
		if (batch || results.get(i)?.controller) return;
		if (!review([c], "Run cell")) return;
		const controller = new AbortController();
		manualRuns.add(controller);
		const snapshot = draft.source;
		try {
			const current = await working();
			if (snapshot !== draft.source) return tell("Source changed. Run again.");
			if ((await execute(current, c, i, controller)) && advance) {
				const inputs = Array.from(paper.querySelectorAll<HTMLElement>(".command pre"));
				const here = slots.get(i)?.parentElement?.querySelector("pre");
				const next =
					inputs[(here ? inputs.indexOf(here) : -1) + 1] ??
					paper.querySelector<HTMLElement>(".paragraph:last-child .prose");
				next?.focus();
			}
		} catch (e) {
			error(e);
		} finally {
			manualRuns.delete(controller);
		}
	}
	async function replay(clean: boolean, restart = false) {
		if (clean ? verify : batch || manualRuns.size) return;
		const snapshot = draft.source,
			revision = draft.revision;
		const cells = parseNotebook(snapshot);
		const bad = cells.find((c) => c.kind === "invalid");
		if (bad) return tell(`Line ${bad.line} · ${bad.diagnostic}`);
		const runs = cells.map((cell, i) => ({ cell, i })).filter(({ cell }) => cell.kind === "run");
		if (!runs.length) return tell("Nothing to run");
		if (
			!review(
				cells,
				clean
					? "Verify in a clean lab · 180 seconds per cell"
					: restart
						? "Discard the working lab and run all"
						: "Run all in the working lab",
			)
		)
			return;
		const controller = new AbortController();
		let current: NotebookLab | undefined;
		const report: string[] = [];
		const started = performance.now();
		const stop = button("Stop", "Stop verification", () => controller.abort());
		try {
			if (clean) verify = controller;
			else {
				if (restart) await reset();
				batch = controller;
				paper.inert = true;
				overlay.inert = true;
				update();
			}
			const manifest = await load();
			current = clean ? await createNotebookLab(manifest, () => {}) : await working();
			for (const [index, { cell, i }] of runs.entries()) {
				controller.signal.throwIfAborted();
				tell(`${clean ? "Verify" : "Run all"} · ${index + 1} of ${runs.length} · ${cell.info}`);
				if (clean) notice.append(stop);
				if (clean) {
					const deadline = AbortSignal.timeout(180000);
					const result = await runCell(current, cell, AbortSignal.any([controller.signal, deadline]));
					report.push(`${cell.info} · exit ${result.exitCode}\n${result.output}`);
					if (result.exitCode !== 0) throw new Error(`Line ${cell.line} · exit ${result.exitCode}`);
				} else if (!(await execute(current, cell, i, controller)))
					throw new Error(`Stopped at line ${cell.line}. Check the result below.`);
			}
			tell(
				clean
					? `Verify passed · revision ${revision}${draft.source !== snapshot ? " (earlier revision)" : ""} · ${runs.length} cells · ${Math.round(performance.now() - started)} ms\n${report.join("\n")}`
					: "Run all passed",
			);
		} catch (e) {
			tell(
				`${(clean ? "Verify · " : "") + (controller.signal.aborted ? "Stopped" : e instanceof Error ? e.message : String(e))}\n${report.join("\n")}`,
			);
		} finally {
			if (clean) {
				verify = undefined;
				await current?.dispose();
			} else {
				batch = undefined;
				paper.inert = false;
				overlay.inert = false;
				update();
			}
		}
	}
	window.addEventListener("pagehide", () => {
		incoming?.abort();
		verify?.abort();
		unlock?.();
		void reset();
	});
	window.addEventListener("beforeunload", (e) => {
		if (dirty || lab) {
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
