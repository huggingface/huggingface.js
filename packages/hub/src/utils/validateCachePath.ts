import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Match huggingface_hub's `_SAFE_PATH_COMPONENT_REGEX` (`[\w-]+` with ASCII flag,
 * added in huggingface_hub#5403): allow ASCII alphanumeric characters, `_`, and `-`
 * so future server-side ETag/hash formats keep working while forbidding path separators,
 * dots, drive letters, and control characters.
 */
const REGEX_SAFE_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * Validate that a server-supplied cache identifier (such as an ETag or commit hash / snapshot ID)
 * is a strict single path segment that cannot traverse or anchor a path on POSIX or Windows.
 */
export function validatePathSegment(value: string, label: string): void {
	if (typeof value !== "string" || !REGEX_SAFE_PATH_SEGMENT.test(value)) {
		throw new TypeError(`Invalid ${label} "${value}": must contain only ASCII letters, digits, "_" or "-".`);
	}
}

/**
 * Assert that `targetPath` resolves strictly inside `baseDir`.
 */
export function assertPathWithin(baseDir: string, targetPath: string): void {
	const resolvedBase = resolve(baseDir);
	const resolvedTarget = resolve(targetPath);
	const rel = relative(resolvedBase, resolvedTarget);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
		throw new TypeError(`Resolved path "${targetPath}" escapes base directory "${baseDir}".`);
	}
}
