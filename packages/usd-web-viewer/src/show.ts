// What the viewer needs of a load beyond the public API. Internal: not exported.
import type * as THREE from "three";
import type { SceneMeta } from "./meta.js";
import type { createPoser } from "./pose.js";
import type { LoadOptions, LoadResult } from "./types.js";

/** Shows meshes as they stream in, before the load resolves. */
export const SHOW: unique symbol = Symbol("show");

export type InternalOptions = LoadOptions & { [SHOW]?: (root: THREE.Group, meta: SceneMeta) => void };

/** What `viewer.pick` needs of a load. */
export const PICKING: unique symbol = Symbol("picking");

export type InternalResult = LoadResult & {
	[PICKING]: Pick<ReturnType<typeof createPoser>, "allParts" | "jointOf">;
};
