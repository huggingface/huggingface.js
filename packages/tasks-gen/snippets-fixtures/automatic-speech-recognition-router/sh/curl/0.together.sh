curl https://router.huggingface.co/v1/audio/transcriptions \
    -X POST \
    -H "Authorization: Bearer $HF_TOKEN" \
    -F file=@"sample1.flac" \
    -F model=openai/whisper-large-v3-turbo:together