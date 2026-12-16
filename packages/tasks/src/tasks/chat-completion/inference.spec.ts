import { describe, expect, it } from "vitest";
import type { ChatCompletionStreamOutput } from "./inference.js";

describe("ChatCompletionStreamOutput", () => {
	it("types tool-call deltas after the first one without id and type", () => {
		// OpenAI-compatible servers send `id` and `type` only on the first piece of a tool call.
		const chunks: ChatCompletionStreamOutput[] = [
			{
				id: "chunk",
				created: 0,
				model: "m",
				system_fingerprint: "",
				choices: [
					{
						index: 0,
						delta: {
							role: "assistant",
							tool_calls: [
								{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "" } },
							],
						},
					},
				],
			},
			{
				id: "chunk",
				created: 0,
				model: "m",
				system_fingerprint: "",
				choices: [
					{
						index: 0,
						delta: { role: "assistant", tool_calls: [{ index: 0, function: { arguments: '{"city":"Paris"}' } }] },
					},
				],
			},
		];

		expect(chunks.map((chunk) => chunk.choices[0]?.delta.tool_calls?.[0]?.id)).toEqual(["call_1", undefined]);
	});
});
