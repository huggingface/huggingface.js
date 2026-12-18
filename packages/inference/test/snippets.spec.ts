import { describe, expect, it } from "vitest";
import type { ModelDataMinimal } from "@huggingface/tasks";
import { getInferenceSnippets } from "../src/snippets/getInferenceSnippets.js";

describe("getInferenceSnippets for router-served tasks", () => {
	it("only shows HF SDK snippets for speech recognition through a named router provider", () => {
		const model: ModelDataMinimal = {
			id: "openai/whisper-large-v3-turbo",
			pipeline_tag: "automatic-speech-recognition",
			tags: [],
			inference: "",
		};
		const snippets = getInferenceSnippets(model, "groq", {
			provider: "groq",
			hfModelId: model.id,
			providerId: "whisper-large-v3-turbo",
			status: "live",
			task: "automatic-speech-recognition",
		});
		expect(snippets.map((s) => s.client).sort()).toEqual(["huggingface.js", "huggingface_hub"]);
	});

	it("keeps raw zero-shot classification snippets for a named provider without a mapping", () => {
		const model: ModelDataMinimal = {
			id: "facebook/bart-large-mnli",
			pipeline_tag: "zero-shot-classification",
			tags: [],
			inference: "",
		};
		const snippets = getInferenceSnippets(model, "together");
		expect(snippets.map((s) => s.client).sort()).toEqual(["curl", "fetch", "requests"]);
	});
});
