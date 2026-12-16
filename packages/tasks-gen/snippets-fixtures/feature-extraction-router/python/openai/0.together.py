import os
from openai import OpenAI

client = OpenAI(
    base_url="https://router.huggingface.co/v1",
    api_key=os.environ["HF_TOKEN"],
)

response = client.embeddings.create(
    model="Qwen/Qwen3-Embedding-8B:together",
    input="Today is a sunny day and I will get some ice cream.",
)

print(response.data[0].embedding)