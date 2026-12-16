import type { CredentialsParams, RepoDesignation } from "../types/public";
import { listFiles } from "./list-files";
import { getHFHubCachePath, getRepoFolderName } from "./cache-management";
import { HUB_URL } from "../consts";
import { createApiError } from "../error";
import { spaceInfo } from "./space-info";
import { datasetInfo } from "./dataset-info";
import { modelInfo } from "./model-info";
import { checkCredentials } from "../utils/checkCredentials";
import { fetchWithServerWarnings } from "../utils/serverWarnings";
import { isBucketRepoType } from "../utils/isBucketRepoType";
import { toRepoId } from "../utils/toRepoId";
import { join, dirname } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { downloadFileToCacheDir } from "./download-file-to-cache-dir";
import { assertPathWithin, validatePathSegment } from "../utils/validateCachePath";
import { validateRelativeFilename, validateRelativePath } from "../utils/validateRelativeFilename";

export const DEFAULT_REVISION = "main";

/**
 * Downloads an entire repository at a given revision in the cache directory {@link getHFHubCachePath}.
 * You can list all cached repositories using {@link scanCachedRepo}
 * @remarks It uses internally {@link downloadFileToCacheDir}.
 */
export async function snapshotDownload(
	params: {
		repo: RepoDesignation;
		cacheDir?: string;
		/**
		 * An optional Git revision id which can be a branch name, a tag, or a commit hash.
		 *
		 * @default "main"
		 */
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<string> {
	let cacheDir: string;
	if (params.cacheDir) {
		cacheDir = params.cacheDir;
	} else {
		cacheDir = getHFHubCachePath();
	}

	let revision: string;
	if (params.revision) {
		revision = params.revision;
	} else {
		revision = DEFAULT_REVISION;
	}

	validateRelativePath(revision, "revision");

	const repoId = toRepoId(params.repo);
	if (isBucketRepoType(repoId.type)) {
		throw new Error(`snapshotDownload is not supported for ${repoId.type} repos.`);
	}
	const storageFolder = join(cacheDir, getRepoFolderName(repoId));
	assertPathWithin(cacheDir, storageFolder);

	let repoInfo: { sha: string };
	switch (repoId.type) {
		case "space":
			repoInfo = await spaceInfo({
				...params,
				name: repoId.name,
				additionalFields: ["sha"],
				revision: revision,
			});
			break;
		case "dataset":
			repoInfo = await datasetInfo({
				...params,
				name: repoId.name,
				additionalFields: ["sha"],
				revision: revision,
			});
			break;
		case "model":
			repoInfo = await modelInfo({
				...params,
				name: repoId.name,
				additionalFields: ["sha"],
				revision: revision,
			});
			break;
		case "kernel": {
			const accessToken = checkCredentials(params);
			const response = await fetchWithServerWarnings(params.fetch)(
				`${params.hubUrl ?? HUB_URL}/api/kernels/${repoId.name}/revision/${encodeURIComponent(revision)}`,
				{
					headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
				},
			);
			if (!response.ok) {
				throw await createApiError(response);
			}
			repoInfo = await response.json();
			break;
		}
	}

	const commitHash = repoInfo.sha;
	validatePathSegment(commitHash, "commitHash");

	if (revision !== commitHash) {
		const refsDir = join(storageFolder, "refs");
		const refPath = join(refsDir, revision);
		assertPathWithin(refsDir, refPath);
		await mkdir(dirname(refPath), { recursive: true });
		await writeFile(refPath, commitHash);
	}

	const snapshotsDir = join(storageFolder, "snapshots");
	const snapshotFolder = join(snapshotsDir, commitHash);
	assertPathWithin(snapshotsDir, snapshotFolder);

	const cursor = listFiles({
		...params,
		repo: params.repo,
		recursive: true,
		revision: commitHash,
	});

	for await (const entry of cursor) {
		switch (entry.type) {
			case "file":
				await downloadFileToCacheDir({
					...params,
					path: entry.path,
					revision: commitHash,
					cacheDir: cacheDir,
				});
				break;
			case "directory": {
				// `downloadFileToCacheDir` validates file paths itself, directories are only created here.
				validateRelativeFilename(entry.path);
				const dirPath = join(snapshotFolder, entry.path);
				assertPathWithin(snapshotFolder, dirPath);
				await mkdir(dirPath, { recursive: true });
				break;
			}
			default:
				throw new Error(`unknown entry type: ${entry.type}`);
		}
	}

	return snapshotFolder;
}
