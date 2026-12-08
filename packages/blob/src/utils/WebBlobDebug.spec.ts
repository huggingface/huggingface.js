import { it } from "vitest";

const url = "https://huggingface.co/spaces/aschen/push-model-from-web/raw/main/mobilenet/model.json";

async function dump(label: string, init?: RequestInit) {
	const r = await fetch(url, init);
	const headers: Record<string, string> = {};
	r.headers.forEach((v, k) => (headers[k] = v));
	console.log(`DEBUG ${label}: status=${r.status} type=${r.type} redirected=${r.redirected} url=${r.url}`);
	console.log(`DEBUG ${label} headers=${JSON.stringify(headers)}`);
	if (init?.method !== "HEAD") {
		const buf = await r.arrayBuffer();
		console.log(`DEBUG ${label} bodyLength=${buf.byteLength}`);
	}
}

it("debug headers", async () => {
	console.log(`DEBUG ua=${navigator.userAgent}`);
	await dump("HEAD#1", { method: "HEAD" });
	await dump("GET#1");
	await dump("HEAD#2", { method: "HEAD" });
	await dump("HEAD-nostore", { method: "HEAD", cache: "no-store" });
	await dump("GET-nostore", { cache: "no-store" });
	await dump("HEAD#3", { method: "HEAD" });
});
