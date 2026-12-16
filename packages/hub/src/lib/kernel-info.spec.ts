import { describe, expect, it, vi } from "vitest";
import { kernelInfo } from "./kernel-info";

describe("kernelInfo", () => {
	const mockResponse = () =>
		new Response(
			JSON.stringify({
				_id: "670000000000000000000001",
				id: "kernels-community/activation",
				author: "kernels-community",
				private: false,
				downloads: 123,
				likes: 45,
				gated: false,
				isLikedByUser: false,
				lastModified: "2026-01-02T03:04:05.000Z",
				repoType: "kernel",
				sha: "a".repeat(40),
				supportedDriverFamilies: ["cuda"],
				trustedPublisher: true,
			}),
		);

	it("should return the kernel info", async () => {
		const fetchMock: typeof fetch = vi.fn().mockResolvedValue(mockResponse());

		const info = await kernelInfo({
			name: "kernels-community/activation",
			fetch: fetchMock,
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"https://huggingface.co/api/kernels/kernels-community/activation/revision/HEAD",
			expect.objectContaining({ headers: {} }),
		);
		expect(info).toEqual({
			id: "670000000000000000000001",
			name: "kernels-community/activation",
			private: false,
			downloads: 123,
			likes: 45,
			gated: false,
			updatedAt: new Date("2026-01-02T03:04:05.000Z"),
		});
	});

	it("should return additional fields for a specific revision", async () => {
		const fetchMock: typeof fetch = vi.fn().mockResolvedValue(mockResponse());

		const info = await kernelInfo({
			name: "kernels-community/activation",
			revision: "main",
			additionalFields: ["sha", "author"],
			fetch: fetchMock,
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"https://huggingface.co/api/kernels/kernels-community/activation/revision/main",
			expect.objectContaining({ headers: {} }),
		);
		expect(info.sha).toBe("a".repeat(40));
		expect(info.author).toBe("kernels-community");
	});
});
