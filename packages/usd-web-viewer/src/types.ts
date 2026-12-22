// The public types; `index` re-exports them.
import type * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** `preview` (default): base color up to `maxTextureSize`, roughness / metallic / occlusion / opacity / emissive maps up to 512 px, no normal maps. `full`: every map, normals included, up to `maxTextureSize`. `none`: no textures. */
export type TextureMode = "none" | "preview" | "full";

export type LoadProgress = (
	| {
			readonly stage: "layers";
			readonly loaded: number;
			/** Grows while layer dependencies are discovered. */ readonly total: number;
			readonly bytes: number;
	  }
	| { readonly stage: "compose"; readonly round: number }
	/** Meshes streaming out of the worker; the load resolves once `loaded === total`. */
	| { readonly stage: "geometry"; readonly loaded: number; readonly total: number }
	| { readonly stage: "textures"; readonly loaded: number; readonly total: number; readonly bytes: number }
) & {
	/**
	 * The whole load, 0 to 1, for a progress bar; it never decreases. Each stage spans a share: `layers` 0–0.4 (`loaded / (total + 1)`,
	 * as more layers may yet be found), `compose` 0.45, `geometry` 0.5–0.8 and `textures` 0.8–1 (`loaded / total`). It reaches 1 when the
	 * last texture settles, or with the `textures` stage when there are none.
	 */
	readonly fraction: number;
};

/**
 * Every request a load makes is sent as `<model-viewer>` sends its own: cookies only to the page's own origin (the browser's default
 * `credentials: 'same-origin'`), no custom headers, no referrer, and only to http(s) URLs (the root URL excepted, as the caller chose it).
 */
export interface LoadOptions {
	/** Default `preview`. */
	textures?: TextureMode | undefined;
	/** Long-side cap for decoded textures, in pixels. Default 1024. */
	maxTextureSize?: number | undefined;
	/** Aborts fetches and the worker; the load rejects with a UsdLoadError of code `aborted`. */
	signal?: AbortSignal | undefined;
	onProgress?: ((progress: LoadProgress) => void) | undefined;
	/** Where the `.wasm` binary is served from. Defaults to the copy next to the package. */
	wasmUrl?: string | URL | undefined;
	/** Where the worker script is served from. Defaults to the copy next to the package. */
	workerUrl?: string | URL | undefined;
	/** Requests in flight at once, a positive integer (anything else throws a RangeError). Default 16 (textures: at most 4 fetched and decoded at once). */
	maxConcurrentFetches?: number | undefined;
	/** Total bytes of USD layers to fetch before failing with a `fetch` error. Default 768 MiB. */
	maxLayerBytes?: number | undefined;
	/** Layer files to request before failing with a `fetch` error. Default 1024. Layers read from inside a `.usdz` package are not requested, so not counted: the package counts once, its contents are bounded by `maxLayerBytes` and the package expansion limits (512 MiB per file, 1 GiB in all). */
	maxLayers?: number | undefined;
	/** Triangles drawn across all meshes, counted once per instance; meshes past it are left out unread with a `triangle-limit` warning. Default 20 million. */
	maxTriangles?: number | undefined;
	/** Mesh instances drawn, PointInstancer placements (nested ones expanded) included; the rest are left out with an `instance-limit` warning. Default 100,000. Many instances of one mesh with the same materials draw as one `THREE.InstancedMesh`. */
	maxInstances?: number | undefined;
	/** Total bytes of texture files, read from packages or fetched (counted as they download); textures past it fail with a `texture-failed` warning. Default 512 MiB. Only PNG, JPEG and WebP up to 16384 px a side and 8192 x 8192 px in area are decoded; others are refused from their header. */
	maxTextureBytes?: number | undefined;
	/**
	 * Loads from these files instead of the network, e.g. ones dropped on the page or picked with `<input type="file" webkitdirectory>`.
	 * Keys are package-relative paths (`pkg/root.usda`, `pkg/Textures/a.png`; a `File`'s `webkitRelativePath` works as is), and the
	 * `url` argument is the key of the root layer. Relative asset paths resolve against their layer's key and match a key exactly
	 * (case-sensitive; `\\` and a leading `./` or `/` are normalised). Paths not in `files` are never fetched: they are missing.
	 * Absolute http(s) paths in the files are fetched like any other. Files are read in the worker only when
	 * needed, counted against `maxLayerBytes` and `maxTextureBytes`.
	 */
	files?: ReadonlyMap<string, Blob> | undefined;
	/**
	 * Variants to select on the default prim instead of the file's own selections, by variant set: SimReady assets often ship their PhysX
	 * joint links switched off, and `{ PhysX: "Enabled" }` reads them. A set or variant the file does not have is ignored.
	 * `info.variantSelections` reports what was selected.
	 */
	variants?: Readonly<Record<string, string>> | undefined;
}

/**
 * - `prim-unsupported`: visible geometry other than meshes and the implicit `Cube` / `Sphere` / `Cylinder` / `Cone` / `Capsule` / `Plane` (e.g. `BasisCurves`, `Points`, `Volume`, Gaussian splats) left out.
 * - `nothing-drawable`: no visible mesh had anything to draw.
 * - `layer-missing`: a layer could not be fetched, or was not an http(s) URL.
 * - `layer-unreadable`: a layer was fetched but could not be parsed; composition goes on without it.
 * - `material-fallback`: materials with neither UsdPreviewSurface nor a supported MDL material (OmniPBR, glTF), e.g. MaterialX only or custom MDL modules, shown grey.
 * - `composition`: what composition reported, e.g. an unresolved reference (the first 5, then a count).
 * - `texture-failed`: an image could not be fetched or read, or was refused (not an http(s) URL, past `maxTextureBytes`, larger than 16384 px a side or 8192 x 8192 px in area, or not PNG, JPEG or WebP); its inputs show their own (authored or default) values.
 * - `triangle-limit`: meshes left out past `maxTriangles`.
 * - `instance-limit`: instances left out past `maxInstances`.
 */
export type WarningCode =
	| "layer-missing"
	| "layer-unreadable"
	| "prim-unsupported"
	| "nothing-drawable"
	| "material-fallback"
	| "composition"
	| "texture-failed"
	| "triangle-limit"
	| "instance-limit"
	| "joint-unreadable";

export interface LoadWarning {
	readonly code: WarningCode;
	readonly message: string;
	/** The layer URL, texture path or an example prim / material path. */
	readonly path?: string | undefined;
}

/**
 * A 4x4 local-to-world matrix in stage space: the stage's own up axis and units, like the meshes' matrices under the root, which
 * turns them Y-up and into meters. The numbers are a column-major three.js matrix: `new THREE.Matrix4().fromArray(m)`, then parent
 * what it places under `root`.
 */
export type UsdMatrix = readonly [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
];

/**
 * What a stage authors for simulation (UsdPhysics), read as authored: nothing is estimated. Masses are in kilograms, densities in
 * kg/m³, inertia in kg·m², joint limits and positions in degrees or meters. Positions and matrices are in stage space (see
 * {@link UsdMatrix}).
 */
export interface UsdPhysics {
	readonly bodies: readonly UsdRigidBody[];
	readonly colliders: readonly UsdCollider[];
	readonly materials: readonly UsdPhysicsMaterial[];
	readonly joints: readonly UsdJoint[];
	/** Prims with `PhysicsArticulationRootAPI`: where an articulation (bodies an engine solves together, like a robot) starts. */
	readonly articulationRoots: readonly string[];
	/** Xforms under a rigid body, which move with it: often named points with no mesh, like a gripper's tip. */
	readonly frames: readonly UsdFrame[];
}

/** An `Xform` under a rigid body. */
export interface UsdFrame {
	readonly path: string;
	/** The nearest rigid body above it. */
	readonly body: string;
	/** Where it is in the authored pose, in stage space; not updated by `setJointPositions`. */
	readonly world: UsdMatrix;
}

/** A prim with `PhysicsRigidBodyAPI`. Its meshes are the ones at or under its path, but not under a nested body. */
export interface UsdRigidBody {
	readonly path: string;
	readonly kinematic: boolean;
	/**
	 * In kilograms: `physics:mass` on the body (`authored`), else the sum of its colliders' own masses when every collider has one
	 * (`colliders`); null otherwise, when the engine would compute it.
	 */
	readonly mass: { readonly value: number; readonly source: "authored" | "colliders" } | null;
	/** In the body's frame, stage units, as authored. */
	readonly centerOfMass: readonly [number, number, number] | null;
	/** kg·m², about `principalAxes`. */
	readonly diagonalInertia: readonly [number, number, number] | null;
	/** `w, x, y, z`, in the body's frame. */
	readonly principalAxes: readonly [number, number, number, number] | null;
	/** Where the body is in the authored pose; not updated by `setJointPositions`. */
	readonly world: UsdMatrix;
	/** Collider prim paths. */
	readonly colliders: readonly string[];
	/** Bodies held to this one by fixed joints (this body is the joint's body0): they move with it. */
	readonly attached: readonly string[];
}

/** A prim with `PhysicsCollisionAPI`. */
export interface UsdCollider {
	readonly path: string;
	/** The nearest rigid body at or above it; null for a static collider. */
	readonly body: string | null;
	/** The prim type as authored: `Mesh`, `Cube`, `Sphere`, `Capsule`, `Cylinder`, `Cone`, `Plane`, ... */
	readonly shape: string;
	/** `physics:approximation` on a mesh as authored: `none`, `convexHull`, `convexDecomposition`, `meshSimplification`, `boundingCube`, `boundingSphere`, `sdf`, ... */
	readonly approximation: string | null;
	/** False for an invisible or guide collision-only mesh, which the viewer does not draw. */
	readonly visual: boolean;
	/** The physics material bound with the `physics` purpose. */
	readonly material: string | null;
	/** Kilograms. */
	readonly mass: number | null;
	/** kg/m³. */
	readonly density: number | null;
}

/** A material with `PhysicsMaterialAPI`. */
export interface UsdPhysicsMaterial {
	readonly path: string;
	/** kg/m³. */
	readonly density: number | null;
	readonly staticFriction: number | null;
	readonly dynamicFriction: number | null;
	readonly restitution: number | null;
}

export type UsdAxis = "X" | "Y" | "Z";

/** A degree of freedom a `PhysicsLimitAPI` instance names. */
export type UsdDof = "transX" | "transY" | "transZ" | "rotX" | "rotY" | "rotZ" | "distance";

/**
 * What a joint is and how far it moves. Field names follow the USD attributes they come from (`lowerLimit`, `coneAngle0Limit`,
 * `minDistance`, `limit:<dof>:physics:low`). Rotations are in degrees, translations in meters; null is unbounded. More kinds may be
 * added: handle unknown ones.
 */
export type UsdJointKind =
	| { readonly kind: "revolute"; readonly axis: UsdAxis; readonly lower: number | null; readonly upper: number | null }
	| { readonly kind: "prismatic"; readonly axis: UsdAxis; readonly lower: number | null; readonly upper: number | null }
	| { readonly kind: "spherical"; readonly axis: UsdAxis; readonly cone0: number | null; readonly cone1: number | null }
	| { readonly kind: "distance"; readonly min: number | null; readonly max: number | null }
	| { readonly kind: "fixed" }
	/** A `PhysicsJoint` (or a joint type this package does not know) limited per degree of freedom; locked where `low > high`. */
	| {
			readonly kind: "generic";
			readonly dofs: readonly { readonly dof: UsdDof; readonly low: number | null; readonly high: number | null }[];
	  };

/** A UsdPhysics joint between two rigid bodies. */
export type UsdJoint = UsdJointKind & {
	readonly path: string;
	/** The prim type as authored, e.g. `PhysicsRevoluteJoint`. */
	readonly type: string;
	/** `physics:jointEnabled`: a disabled joint constrains nothing, so `setJointPositions` neither moves it nor moves bodies through it. */
	readonly enabled: boolean;
	/** Only when authored. */
	readonly displayName: string | null;
	/** The `physics:body0` / `physics:body1` targets as authored; null is the world. */
	readonly target0: string | null;
	readonly target1: string | null;
	/**
	 * The rigid bodies it connects: the nearest rigid body at or above each target, else the topmost collider above it, else the
	 * target itself; null is the world.
	 */
	readonly body0: string | null;
	readonly body1: string | null;
	/** The joint frame on each target (`localPos` and `localRot` placed in the authored pose), without scale; not updated by `setJointPositions`. */
	readonly frame0: UsdMatrix;
	readonly frame1: UsdMatrix;
	/** Computed from the two frames: where the authored poses put the joint (degrees or meters; 0 for the other kinds). */
	readonly rest: number;
	/** A one-way SimReady drive, in this joint's units (degrees or meters). A move of the reference sets this joint to clamp(scale * reference + offset, lower, upper). */
	readonly coupling: {
		readonly reference: string;
		readonly scale: number;
		readonly offset: number;
		readonly lower: number;
		readonly upper: number;
	} | null;
	/** A PhysX or Newton mimic joint, which follows `reference`: `position + gearing * reference + offset = 0`, in degrees or meters. */
	readonly mimic: { readonly reference: string; readonly gearing: number; readonly offset: number } | null;
	/** The motors or springs on the joint (`PhysicsDriveAPI`), one per driven axis. */
	readonly drives: readonly UsdJointDrive[];
};

/**
 * A `PhysicsDriveAPI:<axis>` instance, with the schema's fallbacks for what is not authored and null for an infinite value (no
 * limit), in SI units. Positions are in meters (linear) or degrees (angular). For a
 * force drive (the default), stiffness is in N/m or N·m/°, damping in N·s/m or N·m·s/° and `maxForce` in N or N·m; for an
 * acceleration drive, stiffness is in 1/s², damping in 1/s and `maxForce` in m/s² or °/s².
 */
export interface UsdJointDrive {
	readonly axis: "linear" | "angular" | "distance" | "transX" | "transY" | "transZ" | "rotX" | "rotY" | "rotZ";
	/** `force` or `acceleration`. */
	readonly type: string | null;
	readonly targetPosition: number | null;
	readonly targetVelocity: number | null;
	readonly stiffness: number | null;
	readonly damping: number | null;
	readonly maxForce: number | null;
}

/** A UsdSemantics label set: `semantics:labels:<taxonomy>` on a prim, e.g. `wikidata_class` = `["cabinet"]`. */
export interface UsdLabel {
	readonly path: string;
	readonly taxonomy: string;
	readonly values: readonly string[];
}

/** A variant selection on the stage's default prim (not stage-wide), e.g. `PhysX` = `Enabled`. */
export interface UsdVariantSelection {
	readonly prim: string;
	readonly set: string;
	readonly selection: string;
}

/**
 * A file the stage depends on: a layer it read (USD, or a `.usdz` package, whose own contents are not listed) or a texture a
 * material references outside a package.
 */
export interface UsdDependency {
	/** The fetched URL, or the key in `files` for a local load. */
	readonly url: string;
	readonly kind: "layer" | "texture";
	/** Bytes; null for a texture not fetched: skipped by the texture mode, still loading, or failed (see `warnings`). */
	readonly size: number | null;
}

export type MaterialKind = "preview" | "omnipbr" | "gltf-pbr" | "displayColor" | "fallback";

export interface LoadStats {
	readonly layers: number;
	readonly layerBytes: number;
	readonly missing: number;
	readonly rounds: number;
	readonly fetchMs: number;
	readonly parseMs: number;
	readonly composeMs: number;
	readonly initMs: number;
	readonly totalMs: number;
	readonly wasmMemoryBytes: number;
}

export interface LoadInfo {
	/** As authored, like Pixar's `UsdGeomGetStageUpAxis`: `Y` (default) or `Z`; anything else is drawn as `Y`. */
	readonly upAxis: string;
	readonly metersPerUnit: number;
	readonly meshes: number;
	readonly geometries: number;
	readonly triangles: number;
	readonly materials: number;
	readonly materialKinds: Readonly<Partial<Record<MaterialKind, number>>>;
	readonly stats: LoadStats;
	/** What could not be shown faithfully. Grows (texture failures) until `complete` settles. */
	readonly warnings: readonly LoadWarning[];
	readonly physics: UsdPhysics;
	readonly labels: readonly UsdLabel[];
	readonly variantSelections: readonly UsdVariantSelection[];
	/** The layers the stage read and the textures its materials reference; texture sizes fill in until `complete` settles. */
	readonly dependencies: readonly UsdDependency[];
}

/** A mesh as drawn once: a `THREE.Mesh`, or one instance of a `THREE.InstancedMesh`. */
export interface UsdPart {
	/** The mesh prim's path. */
	readonly path: string;
	/** The rigid body it moves with; null for one that never moves. */
	readonly body: string | null;
	/** The joint to move to drag it: the nearest one above its body in `joints`; null when nothing moves it. */
	readonly joint: UsdJoint | null;
	/** Shares its geometry and materials with other parts: to highlight a part, draw a copy over it. */
	readonly mesh: THREE.Mesh;
	/** Which instance of `mesh` it is; null when `mesh` is not an `InstancedMesh`. */
	readonly instanceId: number | null;
}

export interface LoadResult {
	/** Y-up, in meters. */
	readonly root: THREE.Group;
	readonly info: LoadInfo;
	/** Settles when textures have streamed in; rejects with a UsdLoadError if the load is aborted, disposed or the worker dies. */
	readonly complete: Promise<{ textures: number; failed: number }>;
	/** The joints `setJointPositions` can move: enabled revolute and prismatic joints with a body1, mimic joints included (`mimic` tells them apart). */
	readonly joints: readonly UsdJoint[];
	/**
	 * Moves joints, given by path, to their positions (degrees for a revolute joint, meters for a prismatic one, clamped to its limits,
	 * widened to reach the authored pose) and with them the meshes of their body1, the bodies fixed to them or hanging from them by a ball
	 * joint and everything further down the chain. Linked joints
	 * follow, down a chain of links too. A `mimic` joint and its reference always move together: giving the mimic a position moves its
	 * reference, unless that is given one as well, which then wins. A `coupling` is one-way: the joint follows when its reference
	 * moves, but can be given a position of its own. Other joints stay where they are. Kinematic only: no collisions. All the joints move in one
	 * update, cheap enough for every frame of a drag or a recording. Only enabled revolute and prismatic joints with a body1 can be posed:
	 * anything else, an unknown path or a value that is not a finite number throws and moves nothing. `viewer.load` results re-render by
	 * themselves; for `loadUsd`, render after.
	 */
	setJointPositions(positions: Readonly<Record<string, number>>): void;
	/** Puts every joint back where the authored poses have it. */
	resetJointPositions(): void;
	/** Where every joint in `joints` is now, by path (degrees or meters); `setJointPositions` takes it back. */
	getJointPositions(): Record<string, number>;
	/**
	 * How far `setJointPositions` moves a joint in `joints`, by path, as `[lower, upper]` (degrees or meters), e.g. for a slider: its
	 * limits, widened to reach the authored pose when that lies outside them; null on a side without a limit. Null for any other path.
	 */
	getJointRange(path: string): readonly [number | null, number | null] | null;
	/**
	 * Where a rigid body, a joint (its `frame0`), a frame in `info.physics.frames` or a drawn mesh under a body is now and which way it faces, after
	 * `setJointPositions` and wherever `root` has been moved: in the scene's space, like `Object3D.matrixWorld` and so with `root`'s scale,
	 * not the stage space of `info.physics`. Null for any other path.
	 */
	getWorldMatrix(path: string): THREE.Matrix4 | null;
	/**
	 * Where `setJointPositions(positions)` would put every rigid body, by path, without moving anything: as `getWorldMatrix` would
	 * give it, e.g. to draw a ghost of a door open. Throws for what `setJointPositions` throws for.
	 */
	previewJointPositions(positions: Readonly<Record<string, number>>): Map<string, THREE.Matrix4>;
	/**
	 * The rigid bodies that move when a joint in `joints`, by path, does: its `own`, which hang from it, and those of the joints
	 * `linked` to it. Null for any other path.
	 */
	getMovedBodies(path: string): { readonly own: readonly string[]; readonly linked: readonly string[] } | null;
	/** The meshes drawn for a rigid body, by path, without those of bodies nested under it; every mesh when left out. */
	getParts(body?: string): readonly UsdPart[];
	/** Frees geometries, materials and textures and stops any textures still streaming. */
	dispose(): void;
}

/** A `compose` error whose message starts with `scene too large to load` ran out of WebAssembly memory (4 GiB at most). */
export type UsdLoadErrorCode = "aborted" | "fetch" | "compose" | "worker" | "webgl";

export interface ViewerOptions {
	/** Canvas background. Default: transparent. */
	background?: THREE.ColorRepresentation | undefined;
	/** The WebGL context was lost: the stage is gone (its geometry lived only on the GPU) and any load in flight aborted. */
	onContextLost?: (() => void) | undefined;
	/** The context is back: `reload` loads the last model shown again, with the same options (null if none was shown). */
	onContextRestored?: ((reload: Promise<LoadResult> | null) => void) | undefined;
}

export interface ToBlobOptions {
	type?: "image/png" | "image/webp" | undefined;
	quality?: number | undefined;
	width?: number | undefined;
	height?: number | undefined;
}

/** What `viewer.pick` found. */
export interface PickResult {
	readonly part: UsdPart;
	/** Where on the part, in the scene's space. */
	readonly point: THREE.Vector3;
}

export interface Viewer {
	readonly renderer: THREE.WebGLRenderer;
	readonly scene: THREE.Scene;
	readonly camera: THREE.PerspectiveCamera;
	readonly controls: OrbitControls;
	/** Loads a stage, replacing the current one once its geometry shows. A newer load aborts this one. */
	load(url: string, options?: LoadOptions): Promise<LoadResult>;
	/**
	 * Renders a fresh frame and encodes it, e.g. for a thumbnail: `type` `image/png` (default) or `image/webp` (PNG where the browser
	 * cannot encode WebP, as Safari), `quality` 0–1 for WebP, and an optional size in pixels (giving one keeps the aspect ratio;
	 * default: the canvas's). Rejects when the viewer is disposed or its WebGL context is lost.
	 */
	toBlob(options?: ToBlobOptions): Promise<Blob>;
	/**
	 * The part of the current stage drawn at a point of the page (a pointer event's `clientX` and `clientY`); null when there is none.
	 * It renders one pixel and waits for it: fine for each pointer move, but once a frame at most. Use it instead of `THREE.Raycaster`, which
	 * cannot read the stage's meshes: their vertices are only on the GPU.
	 */
	pick(clientX: number, clientY: number): PickResult | null;
	/** Removes and frees the current stage, and aborts any load in flight. */
	clear(): void;
	/** Points the camera at `object`, by default the current stage. */
	frame(object?: THREE.Object3D): void;
	requestRender(): void;
	/** Frees the renderer, the GPU context, the current stage and any load in flight, and removes the canvas. Safe to call twice. */
	dispose(): void;
}
