import { HUB_URL } from "../consts";
import { createApiError } from "../error";
import type { ApiKernelInfo } from "../types/api/api-kernel";
import type { CredentialsParams } from "../types/public";
import { checkCredentials } from "../utils/checkCredentials";
import { pick } from "../utils/pick";
import { fetchWithServerWarnings } from "../utils/serverWarnings";

export const KERNEL_ADDITIONAL_FIELDS = [
	"author",
	"isLikedByUser",
	"sha",
	"supportedDriverFamilies",
	"trustedPublisher",
] as const satisfies readonly (keyof ApiKernelInfo)[];

export interface KernelEntry {
	id: string;
	name: string;
	private: boolean;
	downloads: number;
	gated: false | "auto" | "manual";
	likes: number;
	updatedAt: Date;
}

export async function kernelInfo<const T extends (typeof KERNEL_ADDITIONAL_FIELDS)[number] = never>(
	params: {
		name: string;
		hubUrl?: string;
		additionalFields?: T[];
		/**
		 * An optional Git revision id which can be a branch name, a tag, or a commit hash.
		 */
		revision?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<KernelEntry & Pick<ApiKernelInfo, T>> {
	const accessToken = params && checkCredentials(params);

	const response = await fetchWithServerWarnings(params.fetch)(
		`${params?.hubUrl || HUB_URL}/api/kernels/${params.name}/revision/${encodeURIComponent(params.revision ?? "HEAD")}`,
		{
			headers: {
				...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
			},
		},
	);

	if (!response.ok) {
		throw await createApiError(response);
	}

	const data: ApiKernelInfo = await response.json();

	return {
		...(params?.additionalFields && pick(data, params.additionalFields)),
		id: data._id,
		name: data.id,
		private: data.private,
		downloads: data.downloads,
		likes: data.likes,
		gated: data.gated,
		updatedAt: new Date(data.lastModified),
	} as KernelEntry & Pick<ApiKernelInfo, T>;
}
