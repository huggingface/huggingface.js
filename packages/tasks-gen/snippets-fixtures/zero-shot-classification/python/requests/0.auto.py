import os
import requests

API_URL = "https://router.huggingface.co/v1/systemone"
headers = {
    "Authorization": f"Bearer {os.environ['HF_TOKEN']}",
}

def query(payload):
    response = requests.post(API_URL, headers=headers, json=payload)
    return response.json()

output = query({
    "model": "baselabs/joey-1",
    "state": "Hi, I recently bought a device from your company but it is not working as advertised and I would like to get reimbursed!",
    "questions": {
        "label": {
            "type": "choice",
            "instructions": "Which label best describes this text?",
            "criteria": {
                "refund": "refund",
                "legal": "legal",
                "faq": "faq"
            }
        }
    }
})