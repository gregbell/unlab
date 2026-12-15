import { button, el } from "./dom.ts";
import { fence, parseNotebook } from "./source.ts";

export function destination(info: string, targets: string[], apply: (next: string) => void) {
	const box = el("dialog", "popover chooser");
	const form = el("form");
	form.method = "dialog";
	const [lang, name = ""] = info.split(/[ \t]+/);
	const [machine, session = "console"] = name.split(":");
	const language = el("select");
	for (const item of ["bash", "sh", "unlab", "text"]) language.add(new Option(item, item, false, item === lang));
	const target = el("input"),
		tab = el("input");
	const names = el("datalist"),
		sessions = el("datalist");
	names.id = "notebook-names";
	sessions.id = "notebook-sessions";
	target.setAttribute("list", names.id);
	tab.setAttribute("list", sessions.id);
	target.value = machine;
	tab.value = session;
	target.placeholder = "client";
	tab.placeholder = "console";
	for (const item of new Set(targets.map((id) => id.split(":")[0]))) names.append(new Option(item, item));
	const label = (title: string, input: HTMLElement) => {
		const field = el("label", "", title);
		field.append(input);
		return field;
	};
	const warning = el("span", "error");
	const cancel = button("Cancel", "Cancel", () => box.close());
	cancel.type = "button";
	const ok = el("button", "accent", "Apply");
	const update = () => {
		target.disabled = tab.disabled = language.value === "unlab" || language.value === "text";
		sessions.replaceChildren();
		for (const id of targets) if (id.startsWith(`${target.value}:`)) sessions.append(new Option(id.split(":")[1]));
	};
	target.oninput = language.onchange = update;
	update();
	form.onsubmit = (e) => {
		e.preventDefault();
		const name = target.value.trim();
		const session = tab.value.trim();
		const next = target.disabled
			? language.value
			: `${language.value} ${name}${session && session !== "console" ? `:${session}` : ""}`;
		const [cell] = parseNotebook(fence(next, "true"));
		if (!target.disabled && (!cell.session || cell.kind !== "run")) {
			warning.textContent = "Enter one machine name and a session such as console or sh1.";
			return;
		}
		box.close();
		apply(next);
	};
	form.append(
		el("strong", "", "Command destination"),
		label("Language", language),
		label("Machine", target),
		names,
		label("Session", tab),
		sessions,
		warning,
		cancel,
		ok,
	);
	box.append(form);
	box.onclose = () => box.remove();
	document.querySelector(".unlab-notebook")?.append(box);
	box.showModal();
}
