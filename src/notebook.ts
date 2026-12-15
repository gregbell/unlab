import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import { type MachineName, machineList, parseSessionId, type SessionId } from "./model/index.ts";
import {
	type Attendant,
	button,
	type Cell,
	type Draft,
	download,
	type Execution,
	el,
	type LabId,
	menu,
	type NotebookLab,
	type NotebookServices,
	notebookEditor,
	type Settling,
} from "./ui/index.ts";

interface Result {
	previous?: Result;
	session?: SessionId;
	target: string;
	generation?: string;
	gone?: boolean;
	historical?: boolean;
	number: number;
	source: string;
	output: string;
	execution: Execution;
	start: number;
	end: number;
	lab: LabId;
	controller?: AbortController;
	figure?: HTMLElement;
}
/** Stop waiting once the signal aborts. The work goes on and settles by itself. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal) {
	return new Promise<T>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		if (signal.aborted) abort();
		signal.addEventListener("abort", abort, { once: true });
		void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}
export async function openNotebook({ labs }: NotebookServices) {
	const {
		drafts,
		newDraft,
		openFile,
		openUrl,
		readDraft,
		saveDraft,
		title,
		editor,
		executeCell,
		floatingTools,
		networkFigure,
		parseNotebook,
		resultText,
		isLive,
		outputOf,
		step,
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
	let draft = newDraft(),
		lab: NotebookLab | undefined,
		opening: Promise<NotebookLab> | undefined;
	let view: ReturnType<typeof editor>;
	const results = new Map<number, Result>();
	const slots = new Map<number, HTMLElement>();
	let batch: AbortController | undefined, verify: AbortController | undefined;
	let runNumber = 0;
	let edits = 0;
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
	const all = button("Run all", "Run all", () => (batch ? batch.abort() : void replay(false)), "accent");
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
		const count = lab ? machineList(lab.store.state).length : 0;
		machines.hidden = !count;
		machines.textContent = `● ${count} machine${count === 1 ? "" : "s"}`;
		machines.className = "machines";
		all.classList.toggle("play", !batch);
		all.hidden = !batch && !parseNotebook(draft.source).some((c) => c.kind === "run");
		all.textContent = batch ? "■ Stop" : "Run all";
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
		edits++;
		if (!verification.hidden && !summary.textContent.includes("Earlier revision"))
			summary.textContent += " · Earlier revision";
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
		const { lines, details } = resultText(r, {
			edited: stale,
			sessionGone: Boolean(r.gone),
			earlierState: Boolean(r.historical) || r.lab !== lab?.id,
		});
		const passed = r.execution.kind === "passed";
		const live = isLive(r.execution);
		const interrupting = r.execution.kind === "interrupting";
		const detail = button(
			passed ? "✓" : live ? "■" : "!",
			interrupting ? "Interrupt sent" : live ? "Interrupt" : "Run details",
			() => (live ? r.controller?.abort() : tell(details)),
			passed ? "good" : "error",
		);
		detail.disabled = interrupting;
		const output = el("pre", "", lines.join("\n"));
		const extras = button("•••", "Result actions", () => {
			const { previous } = r;
			menu(extras, {
				"Submitted source": () => tell(r.source),
				...(previous
					? {
							"Previous run": () =>
								tell(
									[
										resultText(previous, { edited: false, sessionGone: false, earlierState: false }).details,
										previous.source,
										previous.output,
									].join("\n"),
								),
						}
					: {}),
				"Copy output": () => copy(r.output),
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
			});
		});
		if (r.figure && !stale) {
			const summary = el("details");
			summary.append(el("summary", "", "Command output"), output);
			line.append(detail, summary, extras);
			node.append(r.figure);
		} else line.append(detail, output, extras);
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
			targets: () => Object.keys(lab?.store.state.sessions ?? {}),
			hue: (name) => lab?.store.state.machines[name as MachineName]?.hue ?? null,
			reconcile(before, after) {
				const entries = [...results];
				results.clear();
				slots.clear();
				for (const [index, result] of entries) {
					const old = before[index];
					if (!old) continue;
					const matches = (cell: Cell) => cell.info === old.info && cell.code === old.code;
					if (before.filter(matches).length !== 1 || after.filter(matches).length !== 1) continue;
					results.set(after.findIndex(matches), result);
				}
			},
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
		results.clear();
		runNumber = 0;
		for (const run of manualRuns) run.abort();

		tools.clear();
		downloads.replaceChildren();
		const previous = lab ?? (await opening?.catch(() => undefined));
		lab = undefined;
		opening = undefined;
		recolor();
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
		unlock = undefined;
		results.clear();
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
		menu(more, {
			[verify ? "Cancel Verify" : "Verify"]: () => (verify ? verify.abort() : replay(true)),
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
								await reset();
								view.draw();
							}
						},
						"Restart and run all": () => replay(false, true),
					}),
		});
	}
	async function review(cells: readonly Cell[], scope: string) {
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
	async function working() {
		opening ??= labs
			.open({
				announce: tell,
				download(name, mime, bytes) {
					const save = button(`Download ${name}`, `Download ${name}`, () => {
						download(name, mime, bytes);
						save.remove();
					});
					downloads.append(save);
				},
			})
			.then((opened) => {
				opened.lifetime.addEventListener("abort", opened.store.subscribe(recolor), { once: true });
				return opened;
			})
			.catch((e) => {
				opening = undefined;
				throw e;
			});
		lab = await opening;
		return lab;
	}
	let colored = "";
	/** Draws the machine names again when the lab gained or lost a machine. */
	function recolor() {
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
		show(session) {
			if (lab) tools.show(lab, session ?? "Packets", session);
		},
	};
	function markHistory(from: number) {
		for (const [index, r] of results) {
			if (index >= from && !r.historical) {
				r.historical = true;
				refresh(index);
			}
		}
	}
	overlay.addEventListener(
		"keydown",
		(e) => {
			// Run all holds terminal input, so an Enter then never reaches a shell.
			if (!batch && e.key === "Enter" && (e.target as Element).closest(".terminal")) markHistory(0);
		},
		true,
	);
	async function execute(
		current: NotebookLab,
		cell: Cell,
		i: number,
		controller: AbortController,
		stillCurrent?: () => boolean,
	) {
		if (!batch) markHistory(cell.session ? i : 0);
		const previous = results.get(i);
		if (previous) previous.previous = undefined;
		const r: Result = {
			number: ++runNumber,
			session: cell.session,
			previous,
			lab: current.id,
			target: cell.session ?? cell.info,
			source: draft.source.slice(cell.start, cell.end),
			execution: { kind: "preparing" },
			output: "",
			start: current.now(),
			end: 0,
			controller,
		};
		results.set(i, r);
		refresh(i);
		const redraw = () => {
			const index = [...results].find(([, result]) => result === r)?.[0];
			if (index !== undefined) refresh(index);
		};
		const on = (event: Parameters<typeof step>[1]) => {
			r.execution = step(r.execution, event);
		};
		const stop = () => {
			on({ kind: "stop" });
			redraw();
		};
		controller.signal.addEventListener("abort", stop, { once: true });
		try {
			// The runner answers with an outcome. A rejection is a fault of its own, after which nothing is certain.
			const event = await executeCell(current, cell, {
				signal: controller.signal,
				submitted: () => on({ kind: "submitted" }),
				stream: (text) => {
					r.output = text;
					refresh(i);
				},
				stillCurrent,
				attendant,
			}).catch(
				(e: unknown): Settling => ({
					kind: "shell",
					outcome: { kind: "lost", reason: e instanceof Error ? e.message : String(e) },
				}),
			);
			on(event);
			r.output = outputOf(event);
			if (event.kind === "shell" && event.outcome.kind === "exited") r.generation = event.outcome.generation;
			if (
				event.kind === "lines" &&
				event.outcome.kind === "done" &&
				cell.code.split("\n").some((l) => l.trim() === "topology")
			)
				r.figure = networkFigure(current);
			return r.execution.kind === "passed";
		} finally {
			controller.signal.removeEventListener("abort", stop);
			r.end = current.now();
			r.controller = undefined;
			let remaining = 8 * 1024 * 1024;
			for (const [index, entry] of [...results].sort((a, b) => b[1].start - a[1].start)) {
				const length = new TextEncoder().encode(entry.output).length;
				if (length > remaining) {
					entry.output = "Output expired";
					refresh(index);
				} else remaining -= length;
				if (entry.previous) {
					const size = new TextEncoder().encode(entry.previous.output).length;
					if (size > remaining) entry.previous.output = "Output expired";
					else remaining -= size;
				}
			}
			if (lab === current) {
				for (const [index, old] of results) {
					if (old.session && old.generation && !old.gone && old.generation !== current.shellGeneration(old.session)) {
						old.gone = true;
						refresh(index);
					}
				}
			}
			redraw();
			update();
		}
	}
	const manualRuns = new Set<AbortController>();
	async function manual(c: Cell, i: number, advance: boolean) {
		if (batch || results.get(i)?.controller) return;
		const approved = draft;
		if (!(await review([c], "Run cell")) || approved.source !== draft.source || approved.id !== draft.id) return;
		const controller = new AbortController();
		manualRuns.add(controller);
		const snapshot = draft.source;
		try {
			const current = await working();
			if (controller.signal.aborted || current !== lab) return;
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
		if (dirty) await flush();
		const snapshot = draft.source,
			revision = draft.revision,
			reviewedEdits = edits;
		const cells = parseNotebook(snapshot);
		const bad = cells.find((c) => c.kind === "invalid");
		if (bad) return tell(`Line ${bad.line} · ${bad.diagnostic}`);
		const runs = cells.map((cell, i) => ({ cell, i })).filter(({ cell }) => cell.kind === "run");
		if (!runs.length) return tell("Nothing to run");
		if (
			!(await review(
				cells,
				clean
					? "Verify in a clean lab · 180 seconds per cell"
					: restart
						? "Discard the working lab and run all"
						: "Run all in the working lab",
			))
		)
			return;
		const controller = new AbortController();
		let current: NotebookLab | undefined;
		if (reviewedEdits !== edits || (batch && !clean) || (verify && clean))
			return tell("Source changed during review. Run again.");
		const report: string[] = [];
		let reportBytes = 0;
		let release: (() => void) | undefined;
		let passed = false;
		let outcome = "";
		const documentId = draft.id;
		const started = performance.now();
		const stop = button("Stop", "Stop verification", () => controller.abort());
		try {
			if (clean) {
				verify = controller;
				verification.hidden = true;
			} else {
				if (restart) await reset();
				batch = controller;
				file.disabled = true;
				paper.setAttribute("aria-busy", "true");
				update();
			}
			if (clean) {
				const { kernel, unkernel, images } = await labs.environment();
				controller.signal.throwIfAborted();
				report.push(
					`Revision ${revision} · ${runs.length} cells · unkernel ${unkernel} · ${kernel}\n${images.join(", ")}`,
				);
				current = await labs.open();
			} else {
				current = await working();
				const lease = current.reserveInput();
				if ("refused" in lease) throw new Error(lease.refused);
				release = lease.release;
			}
			for (const [index, { cell, i }] of runs.entries()) {
				controller.signal.throwIfAborted();
				if (!clean && edits !== reviewedEdits) throw new Error("Source changed. Replay stopped.");
				tell(`${clean ? "Verify" : "Run all"} · ${index + 1} of ${runs.length} · ${cell.info}`);
				if (clean) notice.append(stop);
				else if (cell.session) notice.append(" · For interactive input, stop and run the cell manually.");
				if (clean) {
					const deadline = AbortSignal.timeout(180000);
					const signal = AbortSignal.any([controller.signal, deadline]);
					const event = await untilAborted(executeCell(current, cell, { signal }), signal);
					signal.throwIfAborted();
					const { outcome } = event;
					if (outcome.kind !== "exited" && outcome.kind !== "done") throw new Error(outputOf(event));
					const exit = outcome.kind === "exited" ? outcome.exit : 0;
					reportBytes += new TextEncoder().encode(outcome.output).length;
					report.push(
						`${cell.info} · exit ${exit}\n${reportBytes <= 8 * 1024 * 1024 ? outcome.output : "Output expired"}${outcome.kind === "exited" && outcome.truncated ? "\nOutput truncated" : ""}`,
					);
					if (exit !== 0) throw new Error(`Line ${cell.line} · exit ${exit}`);
				} else if (
					!(await untilAborted(
						execute(current, cell, i, controller, () => reviewedEdits === edits),
						controller.signal,
					))
				)
					throw new Error(`Stopped at line ${cell.line}. Check the result below.`);
			}
			controller.signal.throwIfAborted();
			passed = true;
			if (!clean) tell(edits === reviewedEdits ? "Run all passed" : "Source changed. Replay stopped.");
		} catch (e) {
			outcome = controller.signal.aborted
				? "Stopped"
				: e instanceof DOMException && e.name === "TimeoutError"
					? "Timed out after 180 seconds"
					: e instanceof Error
						? e.message
						: String(e);
			if (!clean) tell(outcome);
		} finally {
			if (clean) {
				try {
					await current?.dispose();
				} catch (reason) {
					passed = false;
					outcome += ` Cleanup failed. ${String(reason)}`;
				}
				if (controller.signal.aborted) {
					passed = false;
					outcome ||= "Stopped";
				}
				verify = undefined;
				if (documentId === draft.id) {
					verification.hidden = false;
					summary.textContent = `Verify · ${passed ? "Passed" : controller.signal.aborted ? "Cancelled" : "Failed"} · ${Math.round(performance.now() - started)} ms${draft.source === snapshot ? "" : " · Earlier revision"}`;
					const heading = passed
						? `Verify passed · revision ${revision} · ${runs.length} cells · ${Math.round(performance.now() - started)} ms`
						: `Verify · ${outcome}`;
					const text = `${heading}${draft.source === snapshot ? "" : " (earlier revision)"}\n${report.join("\n")}`;
					reportText.textContent = text;
					tell(text);
				}
			} else {
				release?.();
				batch = undefined;
				file.disabled = false;
				paper.removeAttribute("aria-busy");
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
