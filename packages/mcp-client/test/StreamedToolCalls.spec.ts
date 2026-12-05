import type { InferenceClient } from "@huggingface/inference";
import type { ChatCompletionStreamOutput } from "@huggingface/tasks";
import { describe, expect, it } from "vitest";
import { McpClient } from "../src";

function chunk(toolCall: Record<string, unknown>): ChatCompletionStreamOutput {
	return {
		id: "chunk",
		created: 0,
		model: "m",
		system_fingerprint: "",
		choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, ...toolCall }] } }],
	} as ChatCompletionStreamOutput;
}

class StreamingMcpClient extends McpClient {
	constructor(chunks: ChatCompletionStreamOutput[]) {
		super({ provider: "auto", model: "m" });
		this.client = {
			async *chatCompletionStream() {
				yield* chunks;
			},
		} as unknown as InferenceClient;
	}
}

async function run(client: McpClient) {
	const messages = [];
	for await (const item of client.processSingleTurnWithTools([{ role: "user", content: "weather in Paris?" }])) {
		if ("tool_call_id" in item) {
			messages.push(item);
		}
	}
	return messages;
}

describe("streamed tool calls", () => {
	it("takes the id from the first piece of a call", async () => {
		const client = new StreamingMcpClient([
			chunk({ id: "call_1", type: "function", function: { name: "get_weather", arguments: "" } }),
			chunk({ function: { arguments: '{"city":"Paris"}' } }),
		]);

		const [toolMessage] = await run(client);

		expect(toolMessage).toMatchObject({ role: "tool", tool_call_id: "call_1", name: "get_weather" });
	});

	it("fails when a call never gets an id", async () => {
		const client = new StreamingMcpClient([
			chunk({ type: "function", function: { name: "get_weather", arguments: "" } }),
			chunk({ function: { arguments: '{"city":"Paris"}' } }),
		]);

		await expect(run(client)).rejects.toThrow("The streamed tool call at index 0 has no id");
	});
});
