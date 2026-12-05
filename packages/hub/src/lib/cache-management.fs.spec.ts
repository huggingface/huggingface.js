import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scanCacheDir } from "./cache-management";

const MAIN_HASH = "1111111111111111111111111111111111111111";
const PR_HASH = "2222222222222222222222222222222222222222";

let cacheDir: string;
let repoPath: string;

async function writeCacheFile(path: string, content: string): Promise<void> {
	await mkdir(dirname(join(repoPath, path)), { recursive: true });
	await writeFile(join(repoPath, path), content);
}

beforeEach(async () => {
	cacheDir = await mkdtemp(join(tmpdir(), "hf-cache-scan-"));
	repoPath = join(cacheDir, "models--org--name");
});

afterEach(async () => {
	await rm(cacheDir, { recursive: true, force: true });
});

describe("scanCacheDir on disk", () => {
	test("should scan a repo without a refs folder", async () => {
		// Layout written by downloadFileToCacheDir, which never writes refs
		await writeCacheFile(`snapshots/${MAIN_HASH}/config.json`, "{}");

		const result = await scanCacheDir(cacheDir);

		expect(result.warnings).toEqual([]);
		expect(result.repos).toHaveLength(1);
		expect(result.repos[0].id.name).toBe("org/name");
		expect(result.repos[0].revisions[0].refs).toEqual([]);
	});

	test("should include files in snapshot subfolders", async () => {
		await writeCacheFile(`refs/main`, MAIN_HASH);
		await writeCacheFile(`snapshots/${MAIN_HASH}/config.json`, "12345");
		await writeCacheFile(`snapshots/${MAIN_HASH}/1_Pooling/config.json`, "123");

		const result = await scanCacheDir(cacheDir);

		expect(result.warnings).toEqual([]);
		const [repo] = result.repos;
		expect(repo.filesCount).toBe(2);
		expect(repo.size).toBe(8);
		const [revision] = repo.revisions;
		expect(revision.files.map((file) => file.path).sort()).toEqual([
			join(revision.path, "1_Pooling", "config.json"),
			join(revision.path, "config.json"),
		]);
		expect(revision.size).toBe(8);
	});

	test("should read refs stored in subfolders", async () => {
		// snapshotDownload with revision "refs/pr/1" writes refs/refs/pr/1
		await writeCacheFile(`refs/main`, MAIN_HASH);
		await writeCacheFile(`refs/refs/pr/1`, PR_HASH);
		await writeCacheFile(`snapshots/${MAIN_HASH}/config.json`, "{}");
		await writeCacheFile(`snapshots/${PR_HASH}/config.json`, "{}");

		const result = await scanCacheDir(cacheDir);

		expect(result.warnings).toEqual([]);
		const refsByCommit = Object.fromEntries(
			result.repos[0].revisions.map((revision) => [revision.commitOid, revision.refs]),
		);
		expect(refsByCommit).toEqual({
			[MAIN_HASH]: ["main"],
			[PR_HASH]: ["refs/pr/1"],
		});
	});
});
