import { InferenceClient } from "@huggingface/inference";

const client = new InferenceClient(process.env.HF_TOKEN);

const output = await client.featureExtraction({
	model: "Qwen/Qwen3-Embedding-8B",
	inputs: "Today is a sunny day and I will get some ice cream.",
	provider: "together",
});

console.log(output);