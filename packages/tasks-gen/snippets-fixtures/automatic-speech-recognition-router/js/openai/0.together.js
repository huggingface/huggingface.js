import fs from "node:fs";
import { OpenAI } from "openai";

const client = new OpenAI({
	baseURL: "https://router.huggingface.co/v1",
	apiKey: process.env.HF_TOKEN,
});

const transcription = await client.audio.transcriptions.create({
	model: "openai/whisper-large-v3-turbo:together",
	file: fs.createReadStream("sample1.flac"),
});

console.log(transcription.text);