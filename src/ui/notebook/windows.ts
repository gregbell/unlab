import type { CaptureRow, CaptureView } from "../../capture/index.ts";
import { addressOf, heldPorts, machineList, PORTS, type SessionId } from "../../model/index.ts";
import { ip4str } from "../../net/index.ts";
import { button, el } from "./dom.ts";
import { hueStyle } from "./hue.ts";
import type { NotebookLab } from "./lab.ts";
import type { TopologyDevice, TopologySnapshot } from "./results.ts";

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
const packet = (row: CaptureRow) =>
	row.kind === "frame" ? [`${row.time}  ${row.proto}  ${row.len} B  ${row.info}`] : [];
function packetsIn(capture: CaptureView, [start, end]: [number, number]) {
	const from = start - 10,
		to = end + 10;
	const rows: string[] = [];
	for (const frame of capture.frames()) {
		if (frame.t > to) break;
		const at = frame.t < from ? -1 : capture.indexOf(frame.seq);
		if (at >= 0) rows.push(...capture.window(at, 1).flatMap(packet));
	}
	if (capture.expiredThrough < from) return rows.join("\n") || "No packets in this interval.";
	return rows.length
		? ["Earlier packets in this interval have expired.", ...rows].join("\n")
		: "This interval has expired from the capture.";
}
export function floatingTools(layer: HTMLElement, tell: (text: string) => void) {
	let z = 1;
	const dock = el("div", "minimized");
	layer.append(dock);
	const tools = new Map<string, () => void>();
	const cleanups: (() => void)[] = [];
	function show(lab: NotebookLab, title: string, session?: SessionId, interval?: [number, number]) {
		const previous = tools.get(title);
		if (previous) return previous();
		const origin = document.activeElement;
		const screen = session && lab.terminal(session);
		if (session && !screen) throw new Error(`${session} is unavailable. Start the machine first.`);
		const panel = el("aside", "window"),
			bar = el("div", "titlebar"),
			body = el("div", "toolbody");
		panel.setAttribute("aria-label", title);
		panel.style.setProperty("--x", `${Math.max(8, innerWidth - 665 - tools.size * 22)}px`);
		panel.style.setProperty("--y", `${Math.min(innerHeight / 3, 88 + tools.size * 26)}px`);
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
				panel.style.setProperty("--x", `${Math.max(0, Math.min(innerWidth - panel.offsetWidth, p.clientX - x))}px`);
				panel.style.setProperty("--y", `${Math.max(0, Math.min(innerHeight - 48, p.clientY - y))}px`);
			};
			bar.onlostpointercapture = () => {
				bar.onpointermove = null;
			};
		};
		if (screen) {
			body.classList.add("terminal");
			body.onclick = () => screen.setFocused(true);
			// Show the window once its terminal can take the keyboard, or what is typed into it goes nowhere.
			panel.style.visibility = "hidden";
			void screen.mount(body).then(
				() => {
					panel.style.visibility = "";
					restore();
				},
				(reason: unknown) => {
					tools.delete(title);
					panel.remove();
					if (origin instanceof HTMLElement) origin.focus({ preventScroll: true });
					tell(`${title} did not open. ${reason instanceof Error ? reason.message : String(reason)}`);
				},
			);
		} else {
			const pre = el("pre");
			body.append(pre);
			const update = () => {
				if (panel.hidden) return;
				pre.textContent =
					title === "Topology"
						? topology(lab)
						: interval
							? packetsIn(lab.capture, interval)
							: lab.capture.tail(500).flatMap(packet).join("\n") || "No retained packets in this interval.";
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

/** The network of a lab as it is now. Names and addresses come from the lab, including
 * machines whose address is not the default one for their number. */
export function topologySnapshot(lab: NotebookLab): TopologySnapshot {
	const state = lab.store.state;
	return {
		text: topology(lab),
		rows: state.switches.map((name) => {
			const ports = heldPorts(state, name);
			const devices = ports.map((p): TopologyDevice => {
				if (!("machine" in p)) return { name: p.far.switch, label: `Port ${p.far.port}`, hue: null };
				const ip = addressOf(p.machine);
				return { name: p.machine.name, label: ip ? ip4str(ip.ip) : "No address", hue: p.machine.hue };
			});
			devices.splice(Math.floor(devices.length / 2), 0, {
				name,
				label: `${ports.length} of ${PORTS.length} ports`,
				hue: null,
			});
			return devices;
		}),
	};
}
/** One row per live switch. */
export function networkFigure(snapshot: TopologySnapshot) {
	const figure = el("figure", "network");
	figure.setAttribute("aria-label", snapshot.text);
	for (const devices of snapshot.rows) {
		const row = el("div", "network-row");
		row.append(...devices.map(device));
		figure.append(row);
	}
	return figure;
}
/** A machine in its identity hue, or a switch when it has none. */
function device({ name, label, hue }: TopologyDevice) {
	const node = el("div", "device");
	const identity = hueStyle(hue);
	if (identity) node.style.color = identity;
	const icon = el("span", "symbol");
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	const path = document.createElementNS(svg.namespaceURI, "path");
	path.setAttribute(
		"d",
		hue === null ? "M2 7h20v10H2z M6 11v2m4-2v2m4-2v2m4-2v2" : "M2 4h20v12H2z M12 16v4m-5 0h10 M6 8l2 2-2 2m4 0h4",
	);
	svg.append(path);
	icon.append(svg);
	node.append(icon, el("strong", "", name), el("small", "", label));
	return node;
}
