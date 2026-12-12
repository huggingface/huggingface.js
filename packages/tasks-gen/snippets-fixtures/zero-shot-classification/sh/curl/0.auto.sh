curl https://router.huggingface.co/v1/systemone \
    -X POST \
    -d '{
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
    }' \
    -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $HF_TOKEN"