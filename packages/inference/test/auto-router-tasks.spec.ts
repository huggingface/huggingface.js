import { afterEach, describe, expect, it, vi } from "vitest";
import { featureExtraction, textToSpeech } from "../src/index.js";
import { inferenceProviderMappingCache } from "../src/lib/getInferenceProviderMapping.js";

describe("tasks served by the router through OpenRouter", () => {
	afterEach(() => {
		inferenceProviderMappingCache.clear();
	});

	it("sends providers without a client helper to the router as `model:provider`", async () => {
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(() =>
			Promise.resolve(new Response(new Blob(["audio"], { type: "audio/mpeg" }))),
		);

		await textToSpeech(
			{ accessToken: "hf_token", provider: "together", model: "hexgrad/Kokoro-82M", inputs: "Hello" },
			{ fetch: fetchMock },
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://router.huggingface.co/v1/audio/speech");
		expect(JSON.parse(init?.body as string)).toEqual({ input: "Hello", model: "hexgrad/Kokoro-82M:together" });
	});

	it("lets the router pick the provider when `auto` selects a provider without a client helper", async () => {
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>((url) =>
			Promise.resolve(
				String(url).startsWith("https://huggingface.co/api/models/")
					? new Response(
							JSON.stringify({
								inferenceProviderMapping: [
									{
										provider: "nebius",
										hfModelId: "Qwen/Qwen3-Embedding-8B",
										providerId: "qwen/qwen3-embedding-8b",
										status: "live",
										task: "feature-extraction",
									},
									{
										provider: "deepinfra",
										hfModelId: "Qwen/Qwen3-Embedding-8B",
										providerId: "Qwen/Qwen3-Embedding-8B",
										status: "live",
										task: "feature-extraction",
									},
								],
							}),
							{ headers: { "Content-Type": "application/json" } },
						)
					: new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2], index: 0, object: "embedding" }] }), {
							headers: { "Content-Type": "application/json" },
						}),
			),
		);

		const output = await featureExtraction(
			{ accessToken: "hf_token", model: "Qwen/Qwen3-Embedding-8B", inputs: "Hello" },
			{ fetch: fetchMock },
		);

		expect(output).toEqual([[0.1, 0.2]]);
		const [url, init] = fetchMock.mock.calls[1];
		expect(url).toBe("https://router.huggingface.co/v1/embeddings");
		expect(JSON.parse(init?.body as string)).toEqual({ input: "Hello", model: "Qwen/Qwen3-Embedding-8B" });
	});
});
