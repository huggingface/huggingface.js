import { HUB_URL } from "../consts";
import { createApiError } from "../error";
import type { CredentialsParams, RepoDesignation } from "../types/public";
import { checkCredentials } from "../utils/checkCredentials";
import { isBucketRepoType } from "../utils/isBucketRepoType";
import { toRepoId } from "../utils/toRepoId";
import { fetchWithServerWarnings } from "../utils/serverWarnings";

export async function countCommits(
	params: {
		repo: RepoDesignation;
		/**
		 * Revision to list commits from. Defaults to the default branch.
		 */
		revision?: string;
		hubUrl?: string;
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<number> {
	const accessToken = checkCredentials(params);
	const repoId = toRepoId(params.repo);
	if (isBucketRepoType(repoId.type)) {
		throw new TypeError(`countCommits is not supported for ${repoId.type} repos.`);
	}

	// Could upgrade to 1000 commits per page
	const url: string | undefined =
		`${params.hubUrl ?? HUB_URL}/api/${repoId.type}s/${repoId.name}/commits/${encodeURIComponent(
			params.revision ?? "main",
		)}?limit=1`;

	const res: Response = await fetchWithServerWarnings(params.fetch)(url, {
		headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
	});

	if (!res.ok) {
		throw await createApiError(res);
	}

	return parseInt(res.headers.get("x-total-count") ?? "0", 10);
}
