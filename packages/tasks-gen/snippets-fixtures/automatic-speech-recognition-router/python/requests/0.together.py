import os
import requests

API_URL = "https://router.huggingface.co/v1/audio/transcriptions"
headers = {
    "Authorization": f"Bearer {os.environ['HF_TOKEN']}",
}

def query(filename):
    with open(filename, "rb") as f:
        response = requests.post(API_URL, headers=headers, files={"file": f}, data={"model": "openai/whisper-large-v3-turbo:together"})
    return response.json()

output = query("sample1.flac")

print(output["text"])