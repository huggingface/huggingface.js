import os
import requests

API_URL = "https://router.huggingface.co/v1/embeddings"
headers = {
    "Authorization": f"Bearer {os.environ['HF_TOKEN']}",
}

def query(payload):
    response = requests.post(API_URL, headers=headers, json=payload)
    return response.json()

output = query({
    "input_type": "query",
    "input": "Today is a sunny day and I will get some ice cream.",
    "model": "Qwen/Qwen3-Embedding-8B:together"
})

print(output["data"][0]["embedding"])