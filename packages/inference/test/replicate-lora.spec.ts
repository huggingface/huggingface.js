import { describe, expect, it } from "vitest";
import { ReplicateTextToImageTask } from "../src/providers/replicate.js";

describe("Replicate text-to-image LoRA payloads", () => {
	it.each([
		[
			"qwen/qwen-image",
			"weights/realism v2.safetensors",
			"https://huggingface.co/example/style-lora/resolve/main/weights/realism%20v2.safetensors",
		],
		["black-forest-labs/flux-dev-lora", "weights.safetensors", "https://huggingface.co/example/style-lora"],
		["qwen/qwen-image", undefined, undefined],
	])("selects the expected weight URL for %s with path %s", (providerId, adapterWeightsPath, expectedUrl) => {
		const payload = new ReplicateTextToImageTask().preparePayload({
			args: { inputs: "A rainy street" },
			model: providerId,
			mapping: {
				provider: "replicate",
				providerId,
				hfModelId: "example/style-lora",
				task: "text-to-image",
				status: "staging",
				adapter: adapterWeightsPath ? "lora" : undefined,
				adapterWeightsPath,
			},
		});
		expect(payload.input).toEqual({ prompt: "A rainy street", lora_weights: expectedUrl });
	});
});
