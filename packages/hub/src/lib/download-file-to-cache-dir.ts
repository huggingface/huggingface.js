import { getHFHubCachePath, getRepoFolderName } from "./cache-management";
import { dirname, join } from "node:path";
import { rename, lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { PathInfo } from "./paths-info";
import { pathsInfo } from "./paths-info";
import type { CredentialsParams, RepoDesignation } from "../types/public";
import { isBucketRepoType } from "../utils/isBucketRepoType";
import { toRepoId } from "../utils/toRepoId";
import { downloadFile } from "./download-file";
import { modelInfo } from "./model-info";
import { datasetInfo } from "./dataset-info";
import { spaceInfo } from "./space-info";
import { kernelInfo } from "./kernel-info";
import { createSymlink } from "../utils/symlink";
import { assertPathWithin, validatePathSegment } from "../utils/validateCachePath";
import { validateRelativeFilename, validateRelativePath } from "../utils/validateRelativeFilename";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

export const REGEX_COMMIT_HASH: RegExp = new RegExp("^([0-9a-f]{40}|[0-9a-f]{64})$");

function getFilePointer(storageFolder: string, revision: string, relativeFilename: string): string {
	const snapshotPath = join(storageFolder, "snapshots");
	const revisionPath = join(snapshotPath, revision);
	const pointerPath = join(revisionPath, relativeFilename);
	assertPathWithin(revisionPath, pointerPath);
	return pointerPath;
}

/**
 * handy method to check if a file exists, or the pointer of a symlinks exists
 * @param path
 * @param followSymlinks
 */
async function exists(path: string, followSymlinks?: boolean): Promise<boolean> {
	try {
		if (followSymlinks) {
			await stat(path);
		} else {
			await lstat(path);
		}
		return true;
	} catch (err: unknown) {
		return false;
	}
}

/**
 * Without symlinks, two calls can write the same snapshot file. The slower one fails because the blob is gone or,
 * on Windows, because the file is in use, but the file of the other call can be used.
 */
async function isCachedByConcurrentCall(error: unknown, pointerPath: string): Promise<boolean> {
	const code = (error as NodeJS.ErrnoException).code ?? "";
	return ["ENOENT", "EPERM", "EACCES", "EBUSY"].includes(code) && (await exists(pointerPath, true));
}

/**
 * Record in refs/<revision> the commit a branch or tag points to, unless it is already there.
 */
async function updateRef(refPath: string, commitHash: string): Promise<void> {
	try {
		if ((await readFile(refPath, "utf8")) === commitHash) {
			return;
		}
	} catch {
		// missing ref, write it below
	}
	await mkdir(dirname(refPath), { recursive: true });
	await writeFile(refPath, commitHash);
}

/**
 * Download a given file if it's not already present in the local cache.
 * @param params
 * @return the symlink to the blob object
 */
export async function downloadFileToCacheDir(
	params: {
		repo: RepoDesignation;
		path: string;
		/**
		 * If true, will download the raw git file.
		 *
		 * For example, when calling on a file stored with Git LFS, the pointer file will be downloaded instead.
		 */
		raw?: boolean;
		/**
		 * An optional Git revision id which can be a branch name, a tag, or a commit hash.
		 *
		 * @default "main"
		 */
		revision?: string;
		hubUrl?: string;
		cacheDir?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<string> {
	const repoId = toRepoId(params.repo);
	if (isBucketRepoType(repoId.type)) {
		throw new Error(`downloadFileToCacheDir is not supported for ${repoId.type} repos.`);
	}
	// The path comes from the tree API, ie. from the repo, and is joined onto the cache dir below:
	// reject anything that would escape it (see huggingface_hub#4540).
	validateRelativeFilename(params.path);
	const revision = params.revision ?? "main";
	const cacheDir = params.cacheDir ?? getHFHubCachePath();
	const storageFolder = join(cacheDir, getRepoFolderName(repoId));
	assertPathWithin(cacheDir, storageFolder);

	let commitHash: string;
	let refPath: string | undefined;

	if (revision && REGEX_COMMIT_HASH.test(revision)) {
		commitHash = revision;
		const pointerPath = getFilePointer(storageFolder, revision, params.path);
		if (await exists(pointerPath, true)) {
			return pointerPath;
		}
	} else {
		validateRelativePath(revision, "revision");
		if (revision.includes(":")) {
			throw new TypeError(`Invalid revision "${revision}": cannot contain ":".`);
		}
		// Same layout as huggingface_hub: files of a branch or tag go under the snapshot of the commit
		// it points to, recorded in refs/<revision>, not under each file's own last commit.
		const infoParams = { ...params, name: repoId.name, additionalFields: ["sha" as const], revision };
		let repoInfo: { sha: string };
		switch (repoId.type) {
			case "model":
				repoInfo = await modelInfo(infoParams);
				break;
			case "dataset":
				repoInfo = await datasetInfo(infoParams);
				break;
			case "space":
				repoInfo = await spaceInfo(infoParams);
				break;
			case "kernel":
				repoInfo = await kernelInfo(infoParams);
				break;
		}
		validatePathSegment(repoInfo.sha, "commitHash");
		commitHash = repoInfo.sha;
		if (revision !== commitHash) {
			const refsDir = join(storageFolder, "refs");
			const candidateRefPath = join(refsDir, revision);
			assertPathWithin(refsDir, candidateRefPath);
			refPath = candidateRefPath;
		}
		const pointerPath = getFilePointer(storageFolder, commitHash, params.path);
		if (await exists(pointerPath, true)) {
			if (refPath) {
				try {
					await updateRef(refPath, commitHash);
				} catch {
					// the file is already cached, a read-only cache must still serve it
				}
			}
			return pointerPath;
		}
	}

	// pin the metadata and the download to the same commit, even if the branch moves meanwhile
	const pathsInformation: PathInfo[] = await pathsInfo({
		...params,
		paths: [params.path],
		revision: commitHash,
		expand: true,
	});
	if (!pathsInformation || pathsInformation.length !== 1) {
		throw new Error(`cannot get path info for ${params.path}`);
	}

	const info = pathsInformation[0];
	let etag: string;
	if (info.lfs) {
		etag = info.lfs.oid;
	} else if (info.xetHash) {
		etag = info.xetHash;
	} else if (info.oid) {
		etag = info.oid;
	} else {
		throw new Error(`cannot determine etag for ${params.path}`);
	}

	validatePathSegment(etag, "etag");

	const pointerPath = getFilePointer(storageFolder, commitHash, params.path);
	const blobsDir = join(storageFolder, "blobs");
	const blobPath = join(blobsDir, etag);
	assertPathWithin(blobsDir, blobPath);

	if (await exists(pointerPath, true)) {
		if (refPath) {
			try {
				await updateRef(refPath, commitHash);
			} catch {
				// the file is already cached, a read-only cache must still serve it
			}
		}
		return pointerPath;
	}

	// mkdir blob and pointer path parent directory
	await mkdir(dirname(blobPath), { recursive: true });
	await mkdir(dirname(pointerPath), { recursive: true });

	// We might already have the blob but not the pointer
	// shortcut the download if needed
	if (await exists(blobPath)) {
		let linked = true;
		try {
			// create symlinks in snapshot folder to blob object
			await createSymlink({ sourcePath: blobPath, finalPath: pointerPath });
		} catch (error) {
			linked = await isCachedByConcurrentCall(error, pointerPath);
			// without symlinks, a concurrent call may have moved the blob to another snapshot: download it again
			if (!linked && (await exists(blobPath))) {
				throw error;
			}
		}
		if (linked) {
			if (refPath) {
				await updateRef(refPath, commitHash);
			}
			return pointerPath;
		}
	}

	const incomplete = `${blobPath}.incomplete`;
	console.debug(`Downloading ${params.path} to ${incomplete}`);

	const blob: Blob | null = await downloadFile({
		...params,
		revision: commitHash,
	});

	if (!blob) {
		throw new Error(`invalid response for file ${params.path}`);
	}

	await pipeline(Readable.fromWeb(blob.stream() as ReadableStream), createWriteStream(incomplete));

	// rename .incomplete file to expect blob
	await rename(incomplete, blobPath);
	// create symlinks in snapshot folder to blob object
	try {
		await createSymlink({ sourcePath: blobPath, finalPath: pointerPath, newBlob: true });
	} catch (error) {
		if (!(await isCachedByConcurrentCall(error, pointerPath))) {
			throw error;
		}
	}
	if (refPath) {
		await updateRef(refPath, commitHash);
	}
	return pointerPath;
}
