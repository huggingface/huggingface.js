import { HUB_URL } from "../consts";
import { createApiError } from "../error";
import type { ApiCreateRepoPayload } from "../types/api/api-create-repo";
import type { CredentialsParams, RepoDesignation, SpaceHardwareFlavor, SpaceSdk } from "../types/public";
import { base64FromBytes } from "../utils/base64FromBytes";
import { checkCredentials } from "../utils/checkCredentials";
import { isBucketRepoType } from "../utils/isBucketRepoType";
import { toRepoId } from "../utils/toRepoId";
import { fetchWithServerWarnings } from "../utils/serverWarnings";

export async function createRepo(
	params: {
		repo: RepoDesignation;
		/**
		 * If unset, will follow the organization's default setting. (typically public, except for some Enterprise organizations)
		 *
		 * `protected` and `protected-listed` are only supported for Spaces: the code is private but the app is public.
		 * A `protected` Space is unlisted, a `protected-listed` one is listed on the Hub like a public Space.
		 */
		visibility?: "public" | "private" | "protected" | "protected-listed";
		/**
		 * @deprecated Use {@link visibility} instead.
		 */
		private?: boolean;
		resourceGroupId?: string;
		/**
		 * Does not work for buckets
		 */
		license?: string;
		/**
		 * Only a few lightweight files are supported at repo creation - and not for buckets
		 */
		files?: Array<{ content: ArrayBuffer | Blob; path: string }>;
		/** @required for when {@link repo.type} === "space" */
		sdk?: SpaceSdk;
		/**
		 * only used for spaces, ignored for static spaces
		 */
		hardware?: SpaceHardwareFlavor;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & CredentialsParams,
): Promise<{ repoUrl: string; id: string }> {
	const accessToken = checkCredentials(params);
	const repoId = toRepoId(params.repo);
	const [namespace, repoName] = repoId.name.split("/");
	const visibility =
		params.visibility ?? (params.private !== undefined ? (params.private ? "private" : "public") : undefined);

	if (!namespace || !repoName) {
		throw new TypeError(
			`"${repoId.name}" is not a fully qualified repo name. It should be of the form "{namespace}/{repoName}".`,
		);
	}

	const res = isBucketRepoType(repoId.type)
		? await fetchWithServerWarnings(params.fetch)(
				`${params.hubUrl ?? HUB_URL}/api/${repoId.type}s/${namespace}/${repoName}`,
				{
					method: "POST",
					body: JSON.stringify({
						visibility,
						resourceGroupId: params.resourceGroupId,
					}),
					headers: {
						Authorization: `Bearer ${accessToken}`,
						"Content-Type": "application/json",
					},
				},
			)
		: await fetchWithServerWarnings(params.fetch)(`${params.hubUrl ?? HUB_URL}/api/repos/create`, {
				method: "POST",
				body: JSON.stringify({
					name: repoName,
					visibility,
					organization: namespace,
					resourceGroupId: params.resourceGroupId,
					license: params.license,
					...(repoId.type === "space"
						? {
								type: "space",
								sdk: params.sdk ?? "static",
								hardware: params.hardware,
							}
						: {
								type: repoId.type,
							}),
					files: params.files
						? await Promise.all(
								params.files.map(async (file) => ({
									encoding: "base64",
									path: file.path,
									content: base64FromBytes(
										new Uint8Array(file.content instanceof Blob ? await file.content.arrayBuffer() : file.content),
									),
								})),
							)
						: undefined,
				} satisfies ApiCreateRepoPayload),
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Type": "application/json",
				},
			});

	if (!res.ok) {
		throw await createApiError(res);
	}
	const output = await res.json();
	return { repoUrl: output.url, id: output.id };
}
