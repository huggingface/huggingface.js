import os
import requests

API_URL = "https://router.huggingface.co/v1/audio/speech"
headers = {
    "Authorization": f"Bearer {os.environ['HF_TOKEN']}",
}

def query(payload):
    response = requests.post(API_URL, headers=headers, json=payload)
    return response.content

audio_bytes = query({
    "input": "The answer to the universe is 42",
    "model": "hexgrad/Kokoro-82M:together"
})

with open("speech.mp3", "wb") as f:
    f.write(audio_bytes)