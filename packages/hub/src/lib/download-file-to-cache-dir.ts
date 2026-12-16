import { getHFHubCachePath, getRepoFolderName } from "./cache-management";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
import { createSymlink } from "../utils/symlink";
import { assertPathWithin, validatePathSegment } from "../utils/validateCachePath";
import { validateRelativeFilename } from "../utils/validateRelativeFilename";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

export const REGEX_COMMIT_HASH: RegExp = new RegExp("^([0-9a-f]{40}|[0-9a-f]{64})$");
const REGEX_SAFE_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

function validateRevision(revision: string): void {
	if (revision.includes(":")) {
		throw new TypeError(`Invalid revision "${revision}": cannot contain ":".`);
	}
	if (revision.replace(/\\/g, "/").split("/").includes("..")) {
		throw new TypeError(`Invalid revision "${revision}": cannot contain a ".." path segment.`);
	}
	for (const part of [revision, ...revision.split("/")]) {
		if (part.startsWith("/") || part.startsWith("\\") || /^[a-zA-Z]:/.test(part)) {
			throw new TypeError(`Invalid revision "${revision}": cannot be an absolute, drive-relative or UNC path.`);
		}
	}
}

function assertPathWithin(baseDir: string, targetPath: string): void {
	const resolvedBase = resolve(baseDir);
	const resolvedTarget = resolve(targetPath);
	const rel = relative(resolvedBase, resolvedTarget);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
		throw new TypeError(`Resolved path "${targetPath}" escapes base directory "${baseDir}".`);
	}
}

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

	let commitHash: string | undefined;
	let refPath: string | undefined;

	if (revision && REGEX_COMMIT_HASH.test(revision)) {
		commitHash = revision;
		const pointerPath = getFilePointer(storageFolder, revision, params.path);
		if (await exists(pointerPath, true)) {
			return pointerPath;
		}
	} else if (repoId.type === "model" || repoId.type === "dataset" || repoId.type === "space") {
		validateRevision(revision);
		// Same layout as huggingface_hub: files of a branch or tag go under the snapshot of the commit
		// it points to, recorded in refs/<revision>, not under each file's own last commit.
		// (kernel repos have no info endpoint here and keep the per-file layout)
		const infoParams = { ...params, name: repoId.name, additionalFields: ["sha" as const], revision };
		const repoInfo =
			repoId.type === "model"
				? await modelInfo(infoParams)
				: repoId.type === "dataset"
					? await datasetInfo(infoParams)
					: await spaceInfo(infoParams);
		if (typeof repoInfo.sha !== "string" || !REGEX_SAFE_PATH_SEGMENT.test(repoInfo.sha)) {
			throw new TypeError(`Invalid commit hash "${repoInfo.sha}" returned for ${repoId.name}@${revision}`);
		}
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
	const resolvedRevision = commitHash ?? revision;
	const pathsInformation: PathInfo[] = await pathsInfo({
		...params,
		paths: [params.path],
		revision: resolvedRevision,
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

	const snapshotId = commitHash ?? info.lastCommit?.id ?? etag;
	validatePathSegment(snapshotId, "snapshotId");

	const pointerPath = getFilePointer(storageFolder, snapshotId, params.path);
	const blobsDir = join(storageFolder, "blobs");
	const blobPath = join(blobsDir, etag);
	assertPathWithin(blobsDir, blobPath);

	if (await exists(pointerPath, true)) {
		if (refPath && commitHash) {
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
		// create symlinks in snapshot folder to blob object
		await createSymlink({ sourcePath: blobPath, finalPath: pointerPath });
		if (refPath && commitHash) {
			await updateRef(refPath, commitHash);
		}
		return pointerPath;
	}

	const incomplete = `${blobPath}.incomplete`;
	console.debug(`Downloading ${params.path} to ${incomplete}`);

	const blob: Blob | null = await downloadFile({
		...params,
		revision: resolvedRevision,
	});

	if (!blob) {
		throw new Error(`invalid response for file ${params.path}`);
	}

	await pipeline(Readable.fromWeb(blob.stream() as ReadableStream), createWriteStream(incomplete));

	// rename .incomplete file to expect blob
	await rename(incomplete, blobPath);
	// create symlinks in snapshot folder to blob object
	await createSymlink({ sourcePath: blobPath, finalPath: pointerPath });
	if (refPath && commitHash) {
		await updateRef(refPath, commitHash);
	}
	return pointerPath;
}
