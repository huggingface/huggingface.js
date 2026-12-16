import os
from openai import OpenAI

client = OpenAI(
    base_url="https://router.huggingface.co/v1",
    api_key=os.environ["HF_TOKEN"],
)

with open("sample1.flac", "rb") as f:
    transcription = client.audio.transcriptions.create(
        model="openai/whisper-large-v3-turbo:together",
        file=f,
    )

print(transcription.text)