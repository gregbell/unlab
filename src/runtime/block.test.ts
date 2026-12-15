import { expect, test } from "vitest";
import { blockOutput } from "./block.ts";

test("split UTF-8, redraws, echo and text after the tokened prompt", () => {
	const block = blockOutput("abc", "def");
	for (const b of new TextEncoder().encode(
		"echo\r\n\x1eabc:123:bash\x1fstart\rready\r\nπ\x1b[0m\x1b]133;D;0;unlab=def\x07",
	))
		block.write(Uint8Array.of(b));
	expect(block.finish()).toEqual({ pid: "123", interpreter: "bash", output: "ready\nπ", truncated: false });
});
test("retained text ends at a valid character before the budget", () => {
	const block = blockOutput("abc", "def");
	block.write(new TextEncoder().encode(`\x1eabc:42:sh\x1f${"漢".repeat(90000)}`));
	const { output, truncated } = block.finish();
	expect(truncated).toBe(true);
	expect(output).toBe("漢".repeat(Math.floor((256 * 1024) / 3)));
});
