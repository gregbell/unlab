import { addressOf, machineList, type SessionId } from "./model/index.ts";
import { ip4str } from "./net/index.ts";
import type { NotebookLab } from "./notebook-lab.ts";
import { button, el } from "./ui/notebook/dom.ts";

export function topology(lab: NotebookLab) {
	return machineList(lab.store.state)
		.map((m) => {
			const address = addressOf(m);
			return [m.name, address ? ip4str(address.ip) : "—", m.life.phase, m.spec.nics.map((n) => n.net).join(", ")].join(
				"   ",
			);
		})
		.join("\n");
}
export function windows(layer: HTMLElement) {
	let z = 1;
	const dock = el("div", "minimized");
	layer.append(dock);
	const tools = new Map<string, () => void>();
	const cleanups: (() => void)[] = [];
	function show(lab: NotebookLab, title: string, session?: SessionId, interval?: [number, number]) {
		const previous = tools.get(title);
		if (previous) return previous();
		const origin = document.activeElement;
		const screen = session && lab.engine.screens.get(session);
		if (session && !screen) throw new Error(`${session} is unavailable. Start the machine first.`);
		const panel = el("aside", "window"),
			bar = el("div", "titlebar"),
			body = el("div", "toolbody");
		panel.setAttribute("aria-label", title);
		panel.style.left = `${Math.max(8, innerWidth - 665 - tools.size * 22)}px`;
		panel.style.top = `${Math.min(innerHeight / 3, 88 + tools.size * 26)}px`;
		const raise = () => {
			panel.style.zIndex = String(++z);
		};
		const restore = () => {
			panel.hidden = false;
			chip.remove();
			raise();
			screen?.setVisible(true);
			screen?.setFocused(true);
		};
		const chip = button(title, `Restore ${title}`, restore, "restore");
		const hide = (minimize: boolean) => {
			panel.hidden = true;
			screen?.setFocused(false);
			screen?.setVisible(false);
			if (minimize) dock.append(chip);
			else chip.remove();
			if (origin instanceof HTMLElement) origin.focus({ preventScroll: true });
		};
		tools.set(title, restore);
		bar.append(
			el("strong", "", title),
			button("−", "Minimize", () => hide(true)),
			button("□", "Maximize", () => panel.classList.toggle("max")),
			button("×", "Close", () => hide(false)),
		);
		panel.append(bar, body);
		layer.append(panel);
		panel.addEventListener("pointerdown", raise);
		bar.onpointerdown = (e) => {
			if ((e.target as Element).closest("button")) return;
			const x = e.clientX - panel.offsetLeft,
				y = e.clientY - panel.offsetTop;
			bar.setPointerCapture(e.pointerId);
			bar.onpointermove = (p) => {
				panel.style.left = `${Math.max(0, Math.min(innerWidth - panel.offsetWidth, p.clientX - x))}px`;
				panel.style.top = `${Math.max(0, Math.min(innerHeight - 48, p.clientY - y))}px`;
			};
			bar.onlostpointercapture = () => {
				bar.onpointermove = null;
			};
		};
		if (screen) {
			body.classList.add("terminal");
			body.onclick = () => screen.setFocused(true);
			void screen.mount(body).then(restore);
		} else {
			const pre = el("pre");
			body.append(pre);
			const update = () => {
				if (panel.hidden) return;
				pre.textContent =
					title === "Topology"
						? topology(lab)
						: lab.capture
								.tail(500)
								.flatMap((row) => {
									if (
										row.kind !== "frame" ||
										(interval &&
											(Number(row.time) * 1000 < interval[0] - 10 || Number(row.time) * 1000 > interval[1] + 10))
									)
										return [];
									return [`${row.time}  ${row.proto}  ${row.len} B  ${row.info}`];
								})
								.join("\n") || "No retained packets in this interval.";
			};
			update();
			const timer = setInterval(update, 500);
			cleanups.push(() => clearInterval(timer));
		}
		raise();
	}
	return {
		show,
		clear() {
			for (const fn of cleanups.splice(0)) fn();
			tools.clear();
			dock.replaceChildren();
			layer.replaceChildren(dock);
		},
	};
}
