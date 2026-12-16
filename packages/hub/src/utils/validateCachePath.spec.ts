import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { assertPathWithin, validatePathSegment } from "./validateCachePath";

const UNSAFE_SEGMENTS = [
	"",
	".",
	"..",
	"../evil",
	"foo/bar",
	"foo\\bar",
	"..\\..\\evil",
	"a/../../evil",
	"/etc/passwd",
	"C:\\Windows\\evil",
	"D:evil",
	"\\\\attacker\\share",
	"abc.def",
	"abc def",
	"abc\0def",
];

const SAFE_SEGMENTS = [
	"main",
	"dummy-etag",
	"dummy_commit_hash",
	"dd4bc8b21efa05ec961e3efc4ee5e3832a3679c7",
	"a".repeat(64),
	"ABC123_-xyz",
];

describe("validatePathSegment", () => {
	for (const segment of UNSAFE_SEGMENTS) {
		it(`should reject ${JSON.stringify(segment)}`, () => {
			expect(() => validatePathSegment(segment, "etag")).toThrow(TypeError);
		});
	}

	it("should reject non-string values", () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect(() => validatePathSegment(undefined as any, "etag")).toThrow(TypeError);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect(() => validatePathSegment(123 as any, "etag")).toThrow(TypeError);
	});

	for (const segment of SAFE_SEGMENTS) {
		it(`should accept ${JSON.stringify(segment)}`, () => {
			expect(() => validatePathSegment(segment, "etag")).not.toThrow();
		});
	}
});

describe("assertPathWithin", () => {
	const baseDir = join("/tmp", "hf-cache", "models--org--repo");

	it("should allow nested paths inside baseDir", () => {
		expect(() => assertPathWithin(baseDir, join(baseDir, "blobs", "abc123"))).not.toThrow();
		expect(() => assertPathWithin(baseDir, join(baseDir, "snapshots", "abc", "..dots"))).not.toThrow();
	});

	it("should reject baseDir itself", () => {
		expect(() => assertPathWithin(baseDir, baseDir)).toThrow(TypeError);
	});

	it("should reject paths escaping baseDir", () => {
		expect(() => assertPathWithin(baseDir, join(baseDir, "..", "other"))).toThrow(TypeError);
		expect(() => assertPathWithin(baseDir, `${baseDir}-sibling/file`)).toThrow(TypeError);
		expect(() => assertPathWithin(baseDir, "/etc/passwd")).toThrow(TypeError);
	});
});
