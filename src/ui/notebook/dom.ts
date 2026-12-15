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
let dismiss = () => {};
/**
 * A menu under `anchor`. It takes the keyboard focus, unless a `field` keeps it: then the Arrow keys and Enter choose
 * an item from the field, and any other key closes the menu and reaches the field.
 */
export function menu(anchor: HTMLElement, items: Record<string, () => unknown>, field?: HTMLElement) {
	dismiss();
	const opener = document.activeElement;
	const box = el("div", "popover");
	const abort = new AbortController();
	const close = () => {
		box.remove();
		field?.removeAttribute("aria-activedescendant");
		abort.abort();
	};
	dismiss = close;
	const buttons = Object.entries(items).map(([name, fn], i) => {
		const item = button(name, name, () => {
			close();
			fn();
		});
		item.id = `notebook-menu-${i}`;
		return item;
	});
	box.append(...buttons);
	const rect = anchor.getBoundingClientRect();
	document.querySelector(".unlab-notebook")?.append(box);
	box.style.left = `${Math.max(8, Math.min(innerWidth - box.offsetWidth - 10, rect.left))}px`;
	box.style.top = `${Math.max(6, Math.min(innerHeight - box.offsetHeight - 10, rect.bottom + 5))}px`;
	let active = 0;
	const mark = (index: number) => {
		active = (index + buttons.length) % buttons.length;
		for (const [i, item] of buttons.entries()) item.classList.toggle("active", i === active);
		field?.setAttribute("aria-activedescendant", `notebook-menu-${active}`);
	};
	if (field) {
		mark(0);
		// Pressing an item must leave the caret in the field.
		box.onmousedown = (e) => e.preventDefault();
		field.addEventListener("input", close, { signal: abort.signal });
		field.addEventListener("blur", close, { signal: abort.signal });
	} else buttons[0]?.focus({ preventScroll: true });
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
			// An input method owns the keys while it composes.
			if (e.isComposing) return;
			if (e.key === "Escape") {
				close();
				if (!field && opener instanceof HTMLElement) opener.focus();
			} else if (!field) return;
			else if (e.key === "ArrowDown") mark(active + 1);
			else if (e.key === "ArrowUp") mark(active - 1);
			else if (e.key === "Enter") buttons[active]?.click();
			else return close();
			e.preventDefault();
		},
		{ signal: abort.signal, capture: true },
	);
}
