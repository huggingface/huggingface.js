import { BUCKET_REPO_TYPES } from "../consts";
import type { BucketRepoType, RepoType } from "../types/public";
import { typedInclude } from "./typedInclude";

export function isBucketRepoType(type: RepoType): type is BucketRepoType {
	return typedInclude(BUCKET_REPO_TYPES, type);
}
