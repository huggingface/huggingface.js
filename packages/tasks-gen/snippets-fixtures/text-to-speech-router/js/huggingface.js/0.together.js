import { InferenceClient } from "@huggingface/inference";

const client = new InferenceClient(process.env.HF_TOKEN);

const audio = await client.textToSpeech({
    provider: "together",
    model: "hexgrad/Kokoro-82M",
	inputs: "The answer to the universe is 42",
});
// Use the generated audio (it's a Blob)