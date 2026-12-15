const block = (node: Node) => node.nodeName === "DIV" || node.nodeName === "P";

/**
 * The text an editable shows. Chrome keeps a line break as a newline character, a `<br>` or a block element,
 * depending on the element and on how the text arrived, and it never draws the last one: that only holds the
 * caret on an empty last line.
 */
export function read(root: Node) {
	let text = "";
	let edge = false;
	const add = (piece: string) => {
		if (edge && text && !text.endsWith("\n")) text += "\n";
		edge = false;
		text += piece;
	};
	const walk = (node: Node) => {
		for (const child of node.childNodes) {
			if (child instanceof Text) add(child.data);
			else if (child.nodeName === "BR") add("\n");
			else {
				edge ||= block(child);
				walk(child);
				edge ||= block(child);
			}
		}
	};
	walk(root);
	return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** The text to put in an editable so that it shows `text`: the inverse of `read`. */
export function shown(text: string) {
	return text.endsWith("\n") ? `${text}\n` : text;
}
