curl https://router.huggingface.co/v1/embeddings \
    -X POST \
    -H "Authorization: Bearer $HF_TOKEN" \
    -H 'Content-Type: application/json' \
    -d '{
        "input_type": "query",
        "input": "Today is a sunny day and I will get some ice cream.",
        "model": "Qwen/Qwen3-Embedding-8B:together"
    }'