async function query(data) {
	const response = await fetch(
		"https://router.huggingface.co/v1/audio/speech",
		{
			headers: {
				Authorization: `Bearer ${process.env.HF_TOKEN}`,
				"Content-Type": "application/json",
			},
			method: "POST",
			body: JSON.stringify(data),
		}
	);
	const result = await response.blob();
	return result;
}

query({
    input: "The answer to the universe is 42",
    model: "hexgrad/Kokoro-82M:together",
}).then((audio) => {
	// Use the generated audio (it's a Blob)
});