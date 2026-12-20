import { describe, expect, it, vi } from "vitest";
import { InferenceClient } from "../src/InferenceClient.js";

/// Body returned by the OpenAI API for `temperature: 5`
const OPENAI_ERROR_BODY = {
	error: {
		message: "Invalid 'temperature': decimal above maximum value. Expected a value <= 2, but got 5 instead.",
		type: "invalid_request_error",
		param: "temperature",
		code: "decimal_above_max_value",
	},
};

function mockFetch() {
	return vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(() =>
		Promise.resolve(
			new Response(JSON.stringify(OPENAI_ERROR_BODY), {
				status: 400,
				headers: { "Content-Type": "application/json", "x-request-id": "request-id" },
			}),
		),
	);
}

describe("OpenAI-style provider errors", () => {
	const args = {
		provider: "openai",
		model: "openai/gpt-4o-mini",
		messages: [{ role: "user", content: "hi" }],
		temperature: 5,
	};

	it("surfaces error.message for non-streaming chat completion", async () => {
		const fetchMock = mockFetch();
		const client = new InferenceClient("sk-test", { fetch: fetchMock });

		await expect(client.chatCompletion(args)).rejects.toMatchObject({
			message: `Failed to perform inference: ${OPENAI_ERROR_BODY.error.message}`,
			httpResponse: { status: 400, requestId: "request-id", body: OPENAI_ERROR_BODY },
		});
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it("matches the streaming error message", async () => {
		const client = new InferenceClient("sk-test", { fetch: mockFetch() });

		const stream = client.chatCompletionStream(args);
		await expect(stream.next()).rejects.toThrow(`Failed to perform inference: ${OPENAI_ERROR_BODY.error.message}`);
	});
});
