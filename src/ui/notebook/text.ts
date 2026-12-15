const block = (node: Node) => node.nodeName === "DIV" || node.nodeName === "P";

/**
 * The text an editable shows, up to a point in it when one is given. Chrome keeps a line break as a newline
 * character, a `<br>` or a block element, depending on the element and on how the text arrived.
 */
function scan(root: Node, end?: Node, offset = 0) {
	let text = "";
	let edge = false;
	const add = (piece: string) => {
		if (edge && text && !text.endsWith("\n")) text += "\n";
		edge = false;
		text += piece;
	};
	const walk = (node: Node): boolean => {
		for (const [i, child] of [...node.childNodes].entries()) {
			if ((node === end && i === offset) || (child === end && child.nodeName === "BR")) return true;
			if (child instanceof Text) {
				add(child === end ? child.data.slice(0, offset) : child.data);
				if (child === end) return true;
			} else if (child.nodeName === "BR") add("\n");
			else {
				edge ||= block(child);
				if (walk(child)) return true;
				edge ||= block(child);
			}
		}
		return node === end;
	};
	if (walk(root)) add("");
	return text;
}

/** The text of an editable. The browser never draws its last line break: that only holds the caret on an empty last line. */
export function read(root: Node) {
	const text = scan(root);
	return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** The text to put in an editable so that it shows `text`: the inverse of `read`. */
export function shown(text: string) {
	return text.endsWith("\n") ? `${text}\n` : text;
}

/** Where the caret is in `read(root)`, when it is in `root`. */
export function caret(root: Node) {
	const selection = document.getSelection();
	const node = selection?.focusNode;
	if (!node || !root.contains(node)) return undefined;
	return Math.min(scan(root, node, selection.focusOffset).length, read(root).length);
}
