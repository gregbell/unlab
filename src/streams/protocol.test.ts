import { describe, expect, test } from "vitest";
import { parseJsonMessage } from "./protocol.ts";

describe("parseJsonMessage", () => {
	test("parses valid JSON objects with a string type tag", () => {
		expect(parseJsonMessage<{ readonly type: "hello"; readonly n: number }>('{"type":"hello","n":1}')).toEqual({
			type: "hello",
			n: 1,
		});
	});

	test("returns null for malformed JSON, primitives, null, or missing/non-string type", () => {
		expect(parseJsonMessage("{bad json")).toBeNull();
		expect(parseJsonMessage("null")).toBeNull();
		expect(parseJsonMessage("42")).toBeNull();
		expect(parseJsonMessage('"hello"')).toBeNull();
		expect(parseJsonMessage("{}")).toBeNull();
		expect(parseJsonMessage('{"type":123}')).toBeNull();
		expect(parseJsonMessage(Buffer.from("not-json"))).toBeNull();
	});
});
