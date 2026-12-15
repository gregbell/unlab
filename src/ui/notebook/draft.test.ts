import { expect, test } from "vitest";
import { title } from "./draft.ts";

test.each([
	["# My network\n\ntext", "My network"],
	["Some prose\n\n```bash client\n# set peer\npeer=server\n```\n", "Untitled"],
	["#\n\nfoo", "Untitled"],
	["intro\n\n~~~text\n# not this\n~~~\n\n   # This one  \n", "This one"],
	["## Section\n\n# Title #\n", "Title"],
	["Title\n=====\n", "Untitled"],
	["> # quoted\n\n- # listed\n", "Untitled"],
	["    # indented code\n", "Untitled"],
	["﻿# With a mark\r\n\r\ntext\r\n", "With a mark"],
])("the title of %j is %j", (source, expected) => {
	expect(title(source)).toBe(expected);
});
