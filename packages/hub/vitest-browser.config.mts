import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		testTimeout: 60_000,
		exclude: [
			...configDefaults.exclude,
			"src/utils/FileBlob.spec.ts",
			"src/utils/symlink.spec.ts",
			"src/utils/sub-paths.spec.ts",
			"src/lib/cache-management.spec.ts",
			"src/lib/download-file-to-cache-dir.spec.ts",
			"src/lib/snapshot-download.spec.ts",
			"src/lib/upload-files.fs.spec.ts",
			// Because we use node:crypto, and the sha256 state is not kept in browsers
			"src/lib/commit-append.spec.ts",
			// Because we use redirect: "manual" in the test
			"src/lib/oauth-handle-redirect.spec.ts",
			// Because we use a local file
			"src/utils/shardParser.spec.ts",
			// Because vi.mock is not supported in browser mode
			"src/utils/uploadShards.spec.ts",
			"src/utils/sha256-abort.spec.ts",
			"src/utils/createXorb.spec.ts",
		],
	},
});
