import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ReplicateAutomaticSpeechRecognitionTask,
	ReplicateTextToImageTask,
	ReplicateTextToSpeechTask,
	ReplicateTextToVideoTask,
} from "../src/providers/replicate.js";
import { InferenceClientProviderApiError, InferenceClientProviderOutputError } from "../src/errors.js";

const itWithFakeTimers = typeof window !== "undefined" && typeof window.document !== "undefined" ? it.skip : it;

describe("Replicate async polling", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("omits Prefer: wait from request headers", () => {
		const task = new ReplicateTextToVideoTask();
		const headers = task.prepareHeaders({ accessToken: "hf_token", authMethod: "hf-token" }, false);
		expect(headers).toEqual({
			Authorization: "Bearer hf_token",
			"Content-Type": "application/json",
		});
	});

	itWithFakeTimers("polls via router.huggingface.co/replicate until succeeded", async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ id: "pred-1", status: "processing" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						id: "pred-1",
						status: "succeeded",
						output: "https://replicate.delivery/video.mp4",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			)
			.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const task = new ReplicateTextToVideoTask();
		const responsePromise = task.getResponse(
			{
				id: "pred-1",
				status: "starting",
				urls: { get: "https://api.replicate.com/v1/predictions/pred-1" },
			} as unknown as { output?: string },
			"https://router.huggingface.co/replicate/v1/models/lightricks/ltx-2.3-fast/predictions",
			{
				Authorization: "Bearer hf_token",
				"Content-Type": "application/json",
				"X-HF-Bill-To": "my-org",
			},
		);

		await vi.advanceTimersByTimeAsync(1_000);
		const blob = await responsePromise;
		expect(blob).toBeInstanceOf(Blob);
		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			"https://router.huggingface.co/replicate/v1/predictions/pred-1",
			expect.objectContaining({
				method: "GET",
				headers: {
					Authorization: "Bearer hf_token",
					"X-HF-Bill-To": "my-org",
				},
			}),
		);
		expect(fetchMock).toHaveBeenNthCalledWith(3, "https://replicate.delivery/video.mp4", { signal: undefined });
	});

	itWithFakeTimers("polls directly against api.replicate.com when not using HF router", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					id: "pred-2",
					status: "succeeded",
					output: ["https://replicate.delivery/image.webp"],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		vi.stubGlobal("fetch", fetchMock);

		const task = new ReplicateTextToImageTask();
		const responsePromise = task.getResponse(
			{
				id: "pred-2",
				status: "queued",
			} as unknown as { output?: string },
			"https://api.replicate.com/v1/models/qwen/qwen-image/predictions",
			{ Authorization: "Bearer r8_key" },
			"url",
		);

		await vi.advanceTimersByTimeAsync(500);
		const resultUrl = await responsePromise;
		expect(resultUrl).toBe("https://replicate.delivery/image.webp");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.replicate.com/v1/predictions/pred-2",
			expect.objectContaining({
				method: "GET",
				headers: { Authorization: "Bearer r8_key" },
			}),
		);
	});

	it("returns immediately when initial status is succeeded", async () => {
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
		vi.stubGlobal("fetch", fetchMock);

		const task = new ReplicateTextToImageTask();
		const url = await task.getResponse(
			{
				status: "succeeded",
				output: "https://replicate.delivery/done.png",
			} as unknown as { output?: string },
			"https://router.huggingface.co/replicate/v1/models/black-forest-labs/flux-schnell/predictions",
			{ Authorization: "Bearer hf_token" },
			"url",
		);
		expect(url).toBe("https://replicate.delivery/done.png");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects responses missing both status and output", async () => {
		const task = new ReplicateTextToSpeechTask();
		await expect(task.getResponse({} as { output?: string })).rejects.toThrow(InferenceClientProviderOutputError);
	});

	itWithFakeTimers("throws InferenceClientProviderOutputError on failed/canceled/aborted predictions", async () => {
		vi.useFakeTimers();
		const task = new ReplicateAutomaticSpeechRecognitionTask();
		for (const status of ["failed", "canceled", "aborted"] as const) {
			await expect(
				task.getResponse({
					id: "pred-err",
					status,
					error: "boom",
				} as unknown as { output?: string }),
			).rejects.toThrow(`Replicate prediction ${status}: boom`);
		}
	});

	itWithFakeTimers("throws InferenceClientProviderApiError on non-OK poll HTTP response", async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(new Response("Upstream error", { status: 502, headers: { "x-request-id": "req-502" } }));
		vi.stubGlobal("fetch", fetchMock);

		const task = new ReplicateTextToVideoTask();
		const responsePromise = task.getResponse(
			{
				id: "pred-502",
				status: "starting",
				urls: { get: "https://api.replicate.com/v1/predictions/pred-502" },
			} as unknown as { output?: string },
			"https://router.huggingface.co/replicate/v1/models/lightricks/ltx-2.3-fast/predictions",
			{ Authorization: "Bearer hf_token" },
		);
		const rejection = expect(responsePromise).rejects.toBeInstanceOf(InferenceClientProviderApiError);
		await vi.advanceTimersByTimeAsync(500);
		await rejection;
	});

	itWithFakeTimers("aborts polling when AbortSignal fires", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
		vi.stubGlobal("fetch", fetchMock);

		const task = new ReplicateTextToVideoTask();
		const controller = new AbortController();
		const responsePromise = task.getResponse(
			{
				id: "pred-abort",
				status: "starting",
				urls: { get: "https://api.replicate.com/v1/predictions/pred-abort" },
			} as unknown as { output?: string },
			"https://router.huggingface.co/replicate/v1/models/lightricks/ltx-2.3-fast/predictions",
			{ Authorization: "Bearer hf_token" },
			undefined,
			controller.signal,
		);

		controller.abort();
		await expect(responsePromise).rejects.toThrow(/aborted/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
