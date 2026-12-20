import type { CredentialsParams, RepoDesignation, RepoType } from "../types/public";
import { checkCredentials } from "../utils/checkCredentials";
import { isBucketRepoType } from "../utils/isBucketRepoType";
import { toRepoId } from "../utils/toRepoId";
import { HUB_URL } from "../consts";
import { createApiError } from "../error";
import { fetchWithServerWarnings } from "../utils/serverWarnings";

export interface LfsPathInfo {
	oid: string;
	size: number;
	pointerSize: number;
}

export interface CommitInfo {
	id: string;
	title: string;
	date: Date;
}

export interface SecurityFileStatus {
	status: string;
}

export interface PathInfo {
	path: string;
	type: string;
	/**
	 * Not available for bucket repos.
	 */
	oid?: string;
	size: number;
	/**
	 * Only defined when path is LFS pointer. Not available for bucket repos.
	 */
	lfs?: LfsPathInfo;
	/**
	 * Xet-backed hash. Always present for bucket file entries.
	 */
	xetHash?: string;
	/**
	 * Not available for bucket repos, use {@link uploadedAt} instead.
	 */
	lastCommit?: CommitInfo;
	/**
	 * Only available for bucket repos.
	 */
	uploadedAt?: string;
	/**
	 * POSIX file mode (st_mode), e.g. `0o100755`. Only available for bucket files that have a mode set.
	 */
	mode?: number;
	securityFileStatus?: SecurityFileStatus;
}

type ExpandedPathInfo<Repo extends RepoDesignation> = PathInfo & {
	securityFileStatus: SecurityFileStatus;
} & (Repo extends string
		? Repo extends `${infer Prefix}/${string}`
			? "buckets" extends Prefix
				? unknown
				: { lastCommit: CommitInfo }
			: [Repo & `buckets/${string}`] extends [never]
				? { lastCommit: CommitInfo }
				: unknown
		: Repo extends { type: infer Type }
			? "bucket" extends Type
				? unknown
				: { lastCommit: CommitInfo }
			: never);

// A concrete non-bucket overload also preserves generic discriminators such as
// T extends "model" | "dataset", without deferring the return-type conditional.
// Only require lastCommit when the designation excludes buckets. In particular,
// wide strings, uncertain prefixes and RepoId.type unions can still be buckets.
export function pathsInfo(
	params: {
		repo: { type: Exclude<RepoType, "bucket">; name: string };
		paths: string[];
		expand: true; // if expand true
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<(PathInfo & { lastCommit: CommitInfo; securityFileStatus: SecurityFileStatus })[]>;
export function pathsInfo<Repo extends RepoDesignation>(
	params: {
		repo: Repo;
		paths: string[];
		expand: true; // if expand true
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<ExpandedPathInfo<Repo>[]>;
export function pathsInfo(
	params: {
		repo: RepoDesignation;
		paths: string[];
		expand?: boolean;
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<PathInfo[]>;

export async function pathsInfo(
	params: {
		repo: RepoDesignation;
		paths: string[];
		expand?: boolean;
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<PathInfo[]> {
	const accessToken = checkCredentials(params);
	const repoId = toRepoId(params.repo);

	const hubUrl = params.hubUrl ?? HUB_URL;

	const revision = isBucketRepoType(repoId.type) ? undefined : (params.revision ?? "main");
	const url = `${hubUrl}/api/${repoId.type}s/${repoId.name}/paths-info${
		revision ? `/${encodeURIComponent(revision)}` : ""
	}`;

	const resp = await fetchWithServerWarnings(params.fetch)(url, {
		method: "POST",
		headers: {
			...(accessToken && {
				Authorization: `Bearer ${accessToken}`,
			}),
			Accept: "application/json",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			paths: params.paths,
			expand: params.expand,
		}),
	});

	if (!resp.ok) {
		throw await createApiError(resp);
	}

	const json: unknown = await resp.json();
	if (!Array.isArray(json)) {
		throw new Error("malformed response: expected array");
	}

	return json.map((item: PathInfo) => ({
		path: item.path,
		lfs: item.lfs,
		type: item.type,
		oid: item.oid,
		size: item.size,
		xetHash: item.xetHash,
		uploadedAt: item.uploadedAt,
		mode: item.mode,
		securityFileStatus: item.securityFileStatus,
		lastCommit: item.lastCommit
			? {
					date: new Date(item.lastCommit.date),
					title: item.lastCommit.title,
					id: item.lastCommit.id,
				}
			: undefined,
	}));
}
