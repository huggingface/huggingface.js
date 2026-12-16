curl https://router.huggingface.co/v1/audio/speech \
    -X POST \
    -H "Authorization: Bearer $HF_TOKEN" \
    -H 'Content-Type: application/json' \
    -d '{
        "input": "The answer to the universe is 42",
        "model": "hexgrad/Kokoro-82M:together"
    }' \
    --output speech.mp3