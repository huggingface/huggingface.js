import { describe, expect, it, beforeAll } from "vitest";
import { WebBlob } from "./WebBlob";

describe("WebBlob", () => {
	const resourceUrl = new URL("https://huggingface.co/spaces/aschen/push-model-from-web/raw/main/mobilenet/model.json");
	let fullText: string;
	let size: number;
	let contentType: string;
	/**
	 * CDN caches can serve the resource compressed on the fly, without a content length, in which case
	 * WebBlob falls back to downloading it. Bypass them for the tests that check range requests.
	 */
	const noStoreFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store" });

	beforeAll(async () => {
		const response = await noStoreFetch(resourceUrl, { method: "HEAD" });
		size = Number(response.headers.get("content-length"));
		contentType = response.headers.get("content-type") || "";
		fullText = await (await fetch(resourceUrl)).text();
	});

	it("should create a WebBlob with a slice on the entire resource", async () => {
		const webBlob = await WebBlob.create(resourceUrl, { cacheBelow: 0, fetch: noStoreFetch });

		expect(webBlob).toMatchObject({
			url: resourceUrl,
			start: 0,
			end: size,
			contentType,
		});
		expect(webBlob).toBeInstanceOf(WebBlob);
		expect(webBlob.size).toBe(size);
		expect(webBlob.type).toBe(contentType);

		const text = await webBlob.text();
		expect(text).toBe(fullText);

		const streamText = await new Response(webBlob.stream()).text();
		expect(streamText).toBe(fullText);
	});

	it("should create a WebBlob with a slice on the entire resource, cached", async () => {
		const webBlob = await WebBlob.create(resourceUrl, { cacheBelow: 1_000_000 });

		expect(webBlob).not.toBeInstanceOf(WebBlob);
		expect(webBlob.size).toBe(size);
		expect(webBlob.type.replace(/;\s*charset=utf-8/, "")).toBe(contentType.replace(/;\s*charset=utf-8/, ""));

		const text = await webBlob.text();
		expect(text).toBe(fullText);

		const streamText = await new Response(webBlob.stream()).text();
		expect(streamText).toBe(fullText);
	});

	it("should lazy load a LFS file hosted on Hugging Face", async () => {
		const stableDiffusionUrl =
			"https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/unet/diffusion_pytorch_model.fp16.safetensors";
		const url = new URL(stableDiffusionUrl);
		const webBlob = await WebBlob.create(url);

		expect(webBlob.size).toBe(5_135_149_760);
		expect(webBlob).toBeInstanceOf(WebBlob);
		expect(webBlob).toMatchObject({ url });
		expect(await webBlob.slice(10, 22).text()).toBe("__metadata__");
	});

	it("should create a slice on the file", async () => {
		const expectedText = fullText.slice(10, 20);

		const slice = (await WebBlob.create(resourceUrl, { cacheBelow: 0, fetch: noStoreFetch })).slice(10, 20);

		expect(slice).toMatchObject({
			url: resourceUrl,
			start: 10,
			end: 20,
			contentType,
		});
		expect(slice.size).toBe(10);
		expect(slice.type).toBe(contentType);

		const sliceText = await slice.text();
		expect(sliceText).toBe(expectedText);

		const streamText = await new Response(slice.stream()).text();
		expect(streamText).toBe(expectedText);
	});

	describe("when the HEAD response has no content length", () => {
		const body = "some content";
		const headWithoutLength = (extraHeaders: Record<string, string> = {}) =>
			new Response(null, { headers: { "accept-ranges": "bytes", "content-type": "text/plain", ...extraHeaders } });

		it("should use the X-Linked-Size header", async () => {
			const requests: RequestInit[] = [];
			const mockFetch: typeof fetch = async (_input, init) => {
				requests.push(init ?? {});
				return headWithoutLength({ "x-linked-size": "5000000" });
			};

			const blob = await WebBlob.create(resourceUrl, { cacheBelow: 0, fetch: mockFetch });

			expect(blob).toBeInstanceOf(WebBlob);
			expect(blob.size).toBe(5_000_000);
			expect(requests).toHaveLength(1);
		});

		it("should get the size from a range request", async () => {
			const mockFetch: typeof fetch = async (_input, init) =>
				init?.method === "HEAD"
					? headWithoutLength()
					: new Response(body[0], {
							status: 206,
							headers: { "content-range": `bytes 0-0/${body.length}`, "content-type": "text/plain" },
						});

			const blob = await WebBlob.create(resourceUrl, { cacheBelow: 0, fetch: mockFetch });

			expect(blob).toBeInstanceOf(WebBlob);
			expect(blob.size).toBe(body.length);
		});

		it("should use the whole resource when the range is ignored", async () => {
			let getRequests = 0;
			const mockFetch: typeof fetch = async (_input, init) => {
				if (init?.method === "HEAD") {
					return headWithoutLength();
				}
				getRequests++;
				return new Response(body, { headers: { "content-type": "text/plain" } });
			};

			const blob = await WebBlob.create(resourceUrl, { cacheBelow: 0, fetch: mockFetch });

			expect(blob).not.toBeInstanceOf(WebBlob);
			expect(await blob.text()).toBe(body);
			expect(getRequests).toBe(1);
		});

		it("should download the whole resource when the size stays unknown", async () => {
			const mockFetch: typeof fetch = async (_input, init) =>
				init?.method === "HEAD"
					? headWithoutLength()
					: (init?.headers as Record<string, string> | undefined)?.Range
						? new Response(body[0], { status: 206, headers: { "content-range": "bytes 0-0/*" } })
						: new Response(body, { headers: { "content-type": "text/plain" } });

			const blob = await WebBlob.create(resourceUrl, { cacheBelow: 0, fetch: mockFetch });

			expect(blob).not.toBeInstanceOf(WebBlob);
			expect(await blob.text()).toBe(body);
		});
	});

	it("should throw a TypeError on negative start/end", () => {
		const webBlob = new WebBlob(resourceUrl, 0, 100, "text/plain", true, fetch);

		expect(() => webBlob.slice(-5)).toThrow(TypeError);
		expect(() => webBlob.slice(0, -1)).toThrow(TypeError);
	});
});
