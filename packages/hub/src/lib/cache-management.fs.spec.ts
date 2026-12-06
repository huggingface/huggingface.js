import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scanCacheDir } from "./cache-management";

const MAIN_HASH = "1111111111111111111111111111111111111111";
const PR_HASH = "2222222222222222222222222222222222222222";
const BLOB_HASH = "3333333333333333333333333333333333333333";

let cacheDir: string;
let repoPath: string;

async function writeCacheFile(path: string, content: string): Promise<void> {
	await mkdir(dirname(join(repoPath, path)), { recursive: true });
	await writeFile(join(repoPath, path), content);
}

async function linkCacheFile(path: string, target: string): Promise<void> {
	await mkdir(dirname(join(repoPath, path)), { recursive: true });
	await symlink(target, join(repoPath, path));
}

// Creating symlinks needs extra rights on Windows
function canSymlink(): boolean {
	const dir = mkdtempSync(join(tmpdir(), "hf-cache-symlink-"));
	try {
		writeFileSync(join(dir, "target"), "");
		symlinkSync("target", join(dir, "link"));
		return true;
	} catch {
		return false;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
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

	test.skipIf(!canSymlink())("should count a blob once when several snapshot files link to it", async () => {
		// Layout written by the cache downloader: snapshot files are symlinks to blobs
		await writeCacheFile(`refs/main`, MAIN_HASH);
		await writeCacheFile(`blobs/${BLOB_HASH}`, "0123456789");
		await linkCacheFile(`snapshots/${MAIN_HASH}/config.json`, `../../blobs/${BLOB_HASH}`);
		await linkCacheFile(`snapshots/${MAIN_HASH}/1_Pooling/config.json`, `../../../blobs/${BLOB_HASH}`);

		const result = await scanCacheDir(cacheDir);

		expect(result.warnings).toEqual([]);
		const [repo] = result.repos;
		expect(repo.filesCount).toBe(1);
		expect(repo.size).toBe(10);
		const [revision] = repo.revisions;
		expect(revision.files.map((file) => file.path).sort()).toEqual([
			join(revision.path, "1_Pooling", "config.json"),
			join(revision.path, "config.json"),
		]);
		expect(revision.size).toBe(10);
	});
});
