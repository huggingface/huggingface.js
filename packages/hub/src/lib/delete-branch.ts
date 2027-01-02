import { HUB_URL } from "../consts";
import { createApiError } from "../error";
import type { AccessToken, RepoDesignation } from "../types/public";
import { isBucketRepoType } from "../utils/isBucketRepoType";
import { toRepoId } from "../utils/toRepoId";
import { fetchWithServerWarnings } from "../utils/serverWarnings";

export async function deleteBranch(params: {
	repo: RepoDesignation;
	/**
	 * The name of the branch to delete
	 */
	branch: string;
	hubUrl?: string;
	accessToken?: AccessToken;
	fetch?: typeof fetch;
}): Promise<void> {
	const repoId = toRepoId(params.repo);
	if (isBucketRepoType(repoId.type)) {
		throw new TypeError(`deleteBranch is not supported for ${repoId.type} repos.`);
	}
	const res = await fetchWithServerWarnings(params.fetch)(
		`${params.hubUrl ?? HUB_URL}/api/${repoId.type}s/${repoId.name}/branch/${encodeURIComponent(params.branch)}`,
		{
			method: "DELETE",
			headers: {
				...(params.accessToken && {
					Authorization: `Bearer ${params.accessToken}`,
				}),
			},
		},
	);

	if (!res.ok) {
		throw await createApiError(res);
	}
}
