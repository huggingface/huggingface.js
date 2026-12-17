import { describe, expect, it, vi } from "vitest";
import { InferenceClient } from "../src/index.js";

function sseResponse(events: string[], onCancel: () => void): Response {
	const encoder = new TextEncoder();
	let i = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (i < events.length) {
				controller.enqueue(encoder.encode(`data: ${events[i++]}\n\n`));
			}
			// Never close on our own: like a provider that is still generating tokens.
		},
		cancel() {
			onCancel();
		},
	});
	return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

const chunk = (content: string) => JSON.stringify({ choices: [{ index: 0, delta: { content } }] });

describe("innerStreamingRequest", () => {
	it("cancels the response body when the consumer stops iterating early", async () => {
		const onCancel = vi.fn();
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(() =>
			Promise.resolve(sseResponse([chunk("a"), chunk("b"), chunk("c")], onCancel)),
		);
		const client = new InferenceClient("hf_token", { endpointUrl: "http://localhost:8080", fetch: fetchMock });

		for await (const output of client.chatCompletionStream({ model: "model", messages: [] })) {
			expect(output.choices[0].delta.content).toBe("a");
			break;
		}

		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it("cancels the response body when the stream reports an error", async () => {
		const onCancel = vi.fn();
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(() =>
			Promise.resolve(sseResponse([chunk("a"), JSON.stringify({ error: "boom" })], onCancel)),
		);
		const client = new InferenceClient("hf_token", { endpointUrl: "http://localhost:8080", fetch: fetchMock });

		const outputs: string[] = [];
		await expect(async () => {
			for await (const output of client.chatCompletionStream({ model: "model", messages: [] })) {
				outputs.push(output.choices[0].delta.content ?? "");
			}
		}).rejects.toThrow("boom");

		expect(outputs).toEqual(["a"]);
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it("does not cancel the response body once the stream is finished", async () => {
		const onCancel = vi.fn();
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(() =>
			Promise.resolve(sseResponse([chunk("a"), "[DONE]"], onCancel)),
		);
		const client = new InferenceClient("hf_token", { endpointUrl: "http://localhost:8080", fetch: fetchMock });

		const outputs: string[] = [];
		for await (const output of client.chatCompletionStream({ model: "model", messages: [] })) {
			outputs.push(output.choices[0].delta.content ?? "");
		}

		expect(outputs).toEqual(["a"]);
		expect(onCancel).not.toHaveBeenCalled();
	});
});
