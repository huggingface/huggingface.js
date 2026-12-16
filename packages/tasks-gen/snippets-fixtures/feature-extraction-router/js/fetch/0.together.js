async function query(data) {
	const response = await fetch(
		"https://router.huggingface.co/v1/embeddings",
		{
			headers: {
				Authorization: `Bearer ${process.env.HF_TOKEN}`,
				"Content-Type": "application/json",
			},
			method: "POST",
			body: JSON.stringify(data),
		}
	);
	const result = await response.json();
	return result;
}

query({
    input_type: "query",
    input: "Today is a sunny day and I will get some ice cream.",
    model: "Qwen/Qwen3-Embedding-8B:together",
}).then((response) => {
	console.log(response.data[0].embedding);
});