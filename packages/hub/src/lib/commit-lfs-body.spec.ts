import { afterEach, expect, it, vi } from "vitest";

import { XetBlob } from "../utils/XetBlob";

import { commit } from "./commit";

vi.mock("../utils/isFrontend", () => ({ isFrontend: true }));

afterEach(() => {
	vi.restoreAllMocks();
});

it.each(["multipart", "basic"] as const)("uploads edited Blob bytes through an LFS %s request", async (transfer) => {
	const hubUrl = "https://hub.example";
	const path = "model.bin";
	const partBodies = new Map<string, string>();
	const source = new Blob(["abcdef"]);
	// Keep real XetBlob slices, but serve their backing bytes without a CAS request.
	vi.spyOn(XetBlob.prototype, "arrayBuffer").mockImplementation(function (this: XetBlob) {
		return source.slice(this.start, this.end).arrayBuffer();
	});
	vi.spyOn(XetBlob.prototype, "stream").mockImplementation(function (this: XetBlob) {
		return source.slice(this.start, this.end).stream();
	});

	await commit({
		repo: { name: "owner/model", type: "model" },
		title: "Edit binary content",
		hubUrl,
		useXet: false,
		operations: [
			{
				operation: "edit",
				path,
				originalContent: new XetBlob({ size: source.size, hash: "a".repeat(64), refreshUrl: hubUrl + "/token" }),
				edits: [{ start: 2, end: 3, content: new Blob(["XY"]) }],
			},
		],
		fetch: async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname.includes("/preupload/")) {
				return Response.json({ files: [{ path, uploadMode: "lfs" }] });
			}
			if (url.pathname.endsWith("/objects/batch")) {
				const { objects } = JSON.parse(String(init?.body)) as {
					objects: Array<{ oid: string; size: number }>;
				};
				return Response.json({
					transfer,
					objects: objects.map((object) => ({
						...object,
						actions: {
							upload:
								transfer === "multipart"
									? {
											href: hubUrl + "/finish-upload",
											header: {
												chunk_size: "4",
												"1": hubUrl + "/parts/1",
												"2": hubUrl + "/parts/2",
											},
										}
									: { href: hubUrl + "/parts/basic" },
						},
					})),
				});
			}
			if (url.pathname.startsWith("/parts/")) {
				// Part two lies entirely in the original XetBlob, with an empty native store.
				expect(init?.body).toBeInstanceOf(ArrayBuffer);
				const request = new Request(url, { method: "PUT", body: init?.body });
				partBodies.set(url.pathname, await request.text());
				return new Response(null, { headers: { ETag: "test-etag" } });
			}
			if (url.pathname === "/finish-upload") {
				return new Response(null);
			}
			if (url.pathname.includes("/commit/")) {
				return Response.json({ commitOid: "test-commit", commitUrl: hubUrl + "/commit/test-commit" });
			}
			throw new Error("Unexpected request: " + url);
		},
	});

	expect(Object.fromEntries(partBodies)).toEqual(
		transfer === "multipart" ? { "/parts/1": "abXY", "/parts/2": "def" } : { "/parts/basic": "abXYdef" },
	);
});
