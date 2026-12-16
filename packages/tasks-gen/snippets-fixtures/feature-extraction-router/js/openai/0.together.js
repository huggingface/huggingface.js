import { OpenAI } from "openai";

const client = new OpenAI({
	baseURL: "https://router.huggingface.co/v1",
	apiKey: process.env.HF_TOKEN,
});

const response = await client.embeddings.create({
	model: "Qwen/Qwen3-Embedding-8B:together",
	input: "Today is a sunny day and I will get some ice cream.",
});

console.log(response.data[0].embedding);