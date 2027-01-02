async function query(data) {
    const response = await fetch(
		"https://router.huggingface.co/v1/systemone",
        {
            headers: {
				Authorization: `Bearer ${process.env.HF_TOKEN}`,
                "Content-Type": "application/json",
         },
            method: "POST",
            body: JSON.stringify(data),
        }
    );
    const result = await response.json();
    return result;
}

query({
    model: "baselabs/joey-1",
    state: "Hi, I recently bought a device from your company but it is not working as advertised and I would like to get reimbursed!",
    questions: {
        label: {
            type: "choice",
            instructions: "Which label best describes this text?",
            criteria: {
                refund: "refund",
                legal: "legal",
                faq: "faq",
            },
        },
    },
}).then((response) => {
    console.log(JSON.stringify(response));
});