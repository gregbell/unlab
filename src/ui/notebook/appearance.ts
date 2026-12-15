export type Theme = "system" | "latte" | "mocha";

const key = "unlab.notebook.theme";

export interface AppearanceParts {
	/** The element whose `data-appearance` picks the colors. */
	readonly root: HTMLElement;
	/** Where the text being edited is. */
	readonly paper: HTMLElement;
	/** What scrolls the paper. */
	readonly scroller: HTMLElement;
	/** The button whose menu offers the themes. */
	readonly opener: HTMLElement;
	readonly tell: (text: string) => void;
}

/** The page's colors, as the reader chose them or as the system has them. Choosing puts the caret back where it was. */
export function createAppearance({ root, paper, scroller, opener, tell }: AppearanceParts) {
	const dark = matchMedia("(prefers-color-scheme: dark)");
	let theme: string = "system";
	try {
		theme = localStorage.getItem(key) ?? theme;
	} catch {}
	const apply = () => {
		root.dataset.appearance = theme === "system" ? (dark.matches ? "mocha" : "latte") : theme;
	};
	dark.onchange = apply;
	apply();
	let restoreSelection: (() => void) | undefined;
	// Blurring the editor replaces text nodes with highlighted or rendered Markdown.
	// Keep character offsets across the appearance menu instead of a live DOM range.
	paper.addEventListener(
		"blur",
		(event) => {
			restoreSelection = undefined;
			const field = event.target;
			const selection = document.getSelection();
			if (
				event.relatedTarget !== opener ||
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
			const scroll = scroller.scrollTop;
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
				scroller.scrollTop = scroll;
			};
		},
		true,
	);
	return {
		set(value: Theme) {
			theme = value;
			apply();
			restoreSelection?.();
			restoreSelection = undefined;
			try {
				localStorage.setItem(key, value);
			} catch {
				tell("Appearance applies to this tab only.");
			}
		},
	};
}
