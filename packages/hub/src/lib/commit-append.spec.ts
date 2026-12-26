import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { commit } from "./commit";
import type { CommitEditFile, CommitOperation, RangeEditCache } from "./commit";
import { XetBlob } from "../utils/XetBlob";

const MB = 1024 * 1024;

function randomBytes(size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	for (let i = 0; i < size; i += 65_536) {
		crypto.getRandomValues(bytes.subarray(i, i + 65_536));
	}
	return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
	return new Uint8Array(Buffer.concat(parts));
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** A remote xet file backed by local bytes, counting how many of them are read */
class CountingXetBlob extends XetBlob {
	bytesRead = 0;

	constructor(
		private data: Uint8Array,
		hash: string,
	) {
		super({ refreshUrl: "https://hub.local/xet-read-token", size: data.length, hash });
	}

	override slice(start = 0, end = this.size): XetBlob {
		const slice = new Blob([this.data.subarray(start, end)]);
		const count = () => {
			this.bytesRead += slice.size;
		};
		return Object.assign(slice, {
			stream: () => {
				count();
				return Blob.prototype.stream.call(slice);
			},
			arrayBuffer: () => {
				count();
				return Blob.prototype.arrayBuffer.call(slice);
			},
		}) as unknown as XetBlob;
	}
}

/** Commits to a mocked Hub + CAS server, and returns the oid sent for the LFS file */
async function commitFile(operation: CommitOperation, rangeEditCache?: RangeEditCache): Promise<string> {
	let oid: string | undefined;

	await commit({
		repo: "user/model",
		accessToken: "hf_test",
		hubUrl: "https://hub.local",
		title: "test",
		operations: [operation],
		rangeEditCache,
		fetch: async (input, init) => {
			const url = String(input);
			if (url.includes("/preupload/")) {
				return Response.json({ files: [{ path: "log.bin", uploadMode: "lfs" }] });
			}
			if (url.endsWith("/info/lfs/objects/batch")) {
				const { objects } = JSON.parse(String(init?.body));
				oid = objects[0].oid;
				return Response.json({
					transfer: "xet",
					objects: [
						{
							...objects[0],
							actions: {
								upload: {
									href: "https://hub.local/xet-write-token",
									header: {
										"X-Xet-Cas-Url": "https://cas.local",
										"X-Xet-Access-Token": "cas-token",
										"X-Xet-Token-Expiration": String(Math.floor(Date.now() / 1000) + 3600),
									},
								},
							},
						},
					],
				});
			}
			if (url.includes("/commit/")) {
				return Response.json({ commitOid: "0".repeat(40), commitUrl: "https://hub.local/commit", hookOutput: "" });
			}
			if (url.startsWith("https://cas.local") && init?.method === "POST") {
				return Response.json({});
			}
			// Global dedup, reconstruction and file-chunk-hashes queries
			return new Response(null, { status: 404 });
		},
	});

	if (!oid) {
		throw new Error("No LFS object was sent");
	}
	return oid;
}

function edit(originalContent: Blob, edits: CommitEditFile["edits"]): CommitEditFile {
	return { operation: "edit", path: "log.bin", originalContent, edits };
}

function lastHash(cache: RangeEditCache): string {
	return [...cache.keys()][cache.size - 1];
}

describe("commit with rangeEditCache", () => {
	it("does not read the whole file again to compute the sha256 of repeated appends", async () => {
		const rangeEditCache: RangeEditCache = new Map();
		let content = randomBytes(2 * MB);
		await commitFile({ operation: "addOrUpdate", path: "log.bin", content: new Blob([content]) }, rangeEditCache);

		for (let round = 0; round < 3; round++) {
			const original = new CountingXetBlob(content, lastHash(rangeEditCache));
			const appended = [randomBytes(1000 + round), randomBytes(100)];
			const size = content.length;
			content = concat(content, ...appended);

			const oid = await commitFile(
				edit(
					original,
					appended.map((bytes) => ({ content: new Blob([bytes]), start: size, end: size })),
				),
				rangeEditCache,
			);

			expect(oid).toBe(sha256Hex(content));
			// The last term (here, the whole file) is read once to be re-chunked, plus a few
			// small reads (preupload sample, first chunk). Hashing it would be a second full read.
			expect(original.bytesRead).toBeGreaterThanOrEqual(size);
			expect(original.bytesRead).toBeLessThan(1.5 * size);
		}
	});

	it("can append several times to the same version of a file", async () => {
		const rangeEditCache: RangeEditCache = new Map();
		const content = randomBytes(MB);
		await commitFile({ operation: "addOrUpdate", path: "log.bin", content: new Blob([content]) }, rangeEditCache);
		const hash = lastHash(rangeEditCache);

		for (const appended of [randomBytes(10), randomBytes(20)]) {
			const oid = await commitFile(
				edit(new CountingXetBlob(content, hash), [
					{ content: new Blob([appended]), start: content.length, end: content.length },
				]),
				rangeEditCache,
			);
			expect(oid).toBe(sha256Hex(concat(content, appended)));
		}
	});

	it("hashes the whole file when the edit is not a pure append", async () => {
		const rangeEditCache: RangeEditCache = new Map();
		const content = randomBytes(MB);
		const size = content.length;
		await commitFile({ operation: "addOrUpdate", path: "log.bin", content: new Blob([content]) }, rangeEditCache);
		const hash = lastHash(rangeEditCache);
		const inserted = randomBytes(50);

		// Replaces the last 10 bytes
		expect(
			await commitFile(
				edit(new CountingXetBlob(content, hash), [{ content: new Blob([inserted]), start: size - 10, end: size }]),
				rangeEditCache,
			),
		).toBe(sha256Hex(concat(content.subarray(0, size - 10), inserted)));

		// Edits the start of the file and appends
		expect(
			await commitFile(
				edit(new CountingXetBlob(content, hash), [
					{ content: new Blob([inserted]), start: 0, end: 10 },
					{ content: new Blob([inserted]), start: size, end: size },
				]),
				rangeEditCache,
			),
		).toBe(sha256Hex(concat(inserted, content.subarray(10), inserted)));
	});
});
