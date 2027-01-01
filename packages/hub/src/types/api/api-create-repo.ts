import type { SetRequired } from "../../vendor/type-fest/set-required";
import type { GitRepoType, SpaceHardwareFlavor, SpaceSdk } from "../public";
import type { ApiCommitFile } from "./api-commit";

export type ApiCreateRepoPayload = {
	name: string;
	canonical?: boolean;
	license?: string;
	resourceGroupId?: string;
	template?: string;
	organization?: string;
	visibility?: "public" | "private" | "protected" | "protected-listed";
	lfsmultipartthresh?: number;
	files?: SetRequired<ApiCommitFile, "content">[];
} & (
	| {
			type: Exclude<GitRepoType, "space">;
	  }
	| {
			type: "space";
			hardware?: SpaceHardwareFlavor;
			sdk: SpaceSdk;
			sdkVersion?: string;
	  }
);
