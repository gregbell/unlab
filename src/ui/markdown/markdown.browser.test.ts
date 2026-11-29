import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown.ts";

describe("parseMarkdown", () => {
	it("renders manual markup into a reusable fragment and heading index", () => {
		const source = `# Machines

## Disk sizes

See [storage](storage-and-checkpoints.md#disk-sizes).

| Name | Size |
| --- | --- |
| Disk | 1G |

\`\`\`text
lsblk
\`\`\`

> [!WARNING]
>
> Formatting a disk deletes its files.

## Disk sizes
`;
		const { body, headings } = parseMarkdown(source);
		expect(headings).toEqual([
			{ level: 1, id: "machines", title: "Machines" },
			{ level: 2, id: "disk-sizes", title: "Disk sizes" },
			{ level: 2, id: "disk-sizes-1", title: "Disk sizes" },
		]);
		expect(body.querySelector("h2")?.getAttribute("data-heading")).toBe("disk-sizes");
		expect(body.querySelector("h2")?.hasAttribute("id")).toBe(false);
		expect(body.querySelector("a")?.getAttribute("href")).toBe("storage-and-checkpoints.md#disk-sizes");
		expect(body.querySelector("table td")?.textContent).toBe("Disk");
		expect(body.querySelector("pre code")?.textContent).toBe("lsblk\n");
		expect(body.querySelector(".markdown-alert-warning .markdown-alert-title")?.textContent).toBe("Warning");
		expect(body.cloneNode(true).textContent).toContain("Formatting a disk deletes its files.");
	});

	it("removes active markup and global IDs", () => {
		const { body } = parseMarkdown(
			'<h2 id="global">Safe</h2><script>alert(1)</script><a href="javascript:alert(1)">bad</a>',
		);
		expect(body.querySelector("script")).toBeNull();
		expect(body.querySelector("[id]")).toBeNull();
		expect(body.querySelector("a")?.hasAttribute("href")).toBe(false);
	});
});
