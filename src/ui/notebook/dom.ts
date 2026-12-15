export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
	const node = document.createElement(tag);
	node.className = cls;
	if (text) node.textContent = text;
	return node;
}
export function button(text: string, label: string, action: () => unknown, cls = "") {
	const b = el("button", cls, text);
	b.title = label;
	b.setAttribute("aria-label", label);
	b.onclick = () => action();
	return b;
}
export function menu(anchor: HTMLElement, items: Record<string, () => unknown>) {
	document.querySelector(".unlab-notebook .popover")?.remove();
	const box = el("div", "popover");
	for (const [name, fn] of Object.entries(items))
		box.append(
			button(name, name, () => {
				close();
				fn();
			}),
		);
	const rect = anchor.getBoundingClientRect();
	document.querySelector(".unlab-notebook")?.append(box);
	box.style.left = `${Math.max(8, Math.min(innerWidth - box.offsetWidth - 10, rect.left))}px`;
	box.style.top = `${Math.max(6, Math.min(innerHeight - box.offsetHeight - 10, rect.bottom + 5))}px`;
	const abort = new AbortController();
	const close = () => {
		box.remove();
		abort.abort();
	};
	box.querySelector("button")?.focus({ preventScroll: true });
	document.addEventListener(
		"pointerdown",
		(e) => {
			if (!box.contains(e.target as Node)) close();
		},
		{ signal: abort.signal },
	);
	document.addEventListener(
		"keydown",
		(e) => {
			if (e.key === "Escape") close();
		},
		{ signal: abort.signal },
	);
}
