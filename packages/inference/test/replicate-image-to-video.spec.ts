import { afterEach, describe, expect, it, vi } from "vitest";
import { getProviderHelper } from "../src/lib/getProviderHelper.js";
import { ReplicateImageToVideoTask } from "../src/providers/replicate.js";

const itWithFakeTimers = typeof window !== "undefined" && typeof window.document !== "undefined" ? it.skip : it;

describe("ReplicateImageToVideoTask", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("is registered for replicate image-to-video", () => {
		const helper = getProviderHelper("replicate", "image-to-video");
		expect(helper).toBeInstanceOf(ReplicateImageToVideoTask);
	});

	it("encodes Blob inputs and maps image keys including first_frame_image", async () => {
		const task = new ReplicateImageToVideoTask();
		const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
		const prepared = await task.preparePayloadAsync({
			model: "Lightricks/LTX-2.3",
			provider: "replicate",
			inputs: blob,
			parameters: { prompt: "camera pans left" },
		});

		const payload = task.preparePayload({
			args: prepared as unknown as Parameters<typeof task.preparePayload>[0]["args"],
			model: "lightricks/ltx-2.3-fast",
			mapping: {
				provider: "replicate",
				hfModelId: "Lightricks/LTX-2.3",
				providerId: "lightricks/ltx-2.3-fast",
				status: "live",
				task: "image-to-video",
			},
		});

		const expectedDataUrl = "data:image/png;base64,iVBORw==";
		expect(payload).toEqual({
			input: {
				model: "Lightricks/LTX-2.3",
				provider: "replicate",
				prompt: "camera pans left",
				image: expectedDataUrl,
				images: [expectedDataUrl],
				input_image: expectedDataUrl,
				input_images: [expectedDataUrl],
				first_frame_image: expectedDataUrl,
				lora_weights: undefined,
			},
			version: undefined,
		});
	});

	itWithFakeTimers("polls asynchronously and downloads video output", async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						id: "vid-1",
						status: "succeeded",
						output: "https://replicate.delivery/clip.mp4",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			)
			.mockResolvedValueOnce(new Response(new Uint8Array([0, 0, 0, 24]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const task = new ReplicateImageToVideoTask();
		const promise = task.getResponse(
			{
				id: "vid-1",
				status: "starting",
				urls: { get: "https://api.replicate.com/v1/predictions/vid-1" },
			} as unknown as { output?: string },
			"https://router.huggingface.co/replicate/v1/models/lightricks/ltx-2.3-fast/predictions",
			{ Authorization: "Bearer hf_token" },
		);

		await vi.advanceTimersByTimeAsync(500);
		const out = await promise;
		expect(out).toBeInstanceOf(Blob);
		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			"https://router.huggingface.co/replicate/v1/predictions/vid-1",
			expect.objectContaining({ method: "GET", headers: { Authorization: "Bearer hf_token" } }),
		);
		expect(fetchMock).toHaveBeenNthCalledWith(2, "https://replicate.delivery/clip.mp4", { signal: undefined });
	});
});
