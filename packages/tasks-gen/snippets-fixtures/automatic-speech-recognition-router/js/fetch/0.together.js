import fs from "node:fs";

async function query(filename) {
	const form = new FormData();
	form.append("file", new Blob([fs.readFileSync(filename)]), filename);
	form.append("model", "openai/whisper-large-v3-turbo:together");
	const response = await fetch(
		"https://router.huggingface.co/v1/audio/transcriptions",
		{
			headers: {
				Authorization: `Bearer ${process.env.HF_TOKEN}`,
			},
			method: "POST",
			body: form,
		}
	);
	const result = await response.json();
	return result;
}

query("sample1.flac").then((response) => {
	console.log(response.text);
});