/**
 * Base URL of the Hugging Face Hub.
 */
export const HUB_URL = "https://huggingface.co";

/**
 * Git-backed repository types on the Hugging Face Hub.
 */
export const GIT_REPO_TYPES = ["space", "dataset", "model", "kernel"] as const;

/**
 * Bucket-backed (non-Git) repository types on the Hugging Face Hub.
 */
export const BUCKET_REPO_TYPES = ["bucket", "container"] as const;

/**
 * Valid repository types on the Hugging Face Hub.
 */
export const REPO_TYPES = [...GIT_REPO_TYPES, ...BUCKET_REPO_TYPES] as const;
