import * as THREE from "three";
import type { LoadResult, UsdFrame, UsdJoint, UsdRigidBody } from "./types.js";

/** A drawn copy of a mesh: a `THREE.Mesh`, or one instance of a `THREE.InstancedMesh`. */
interface Target {
	mesh: THREE.Mesh;
	index: number | null;
	rest: THREE.Matrix4;
}

/** What `setJointPositions` can move: an enabled revolute or prismatic joint that moves a body. */
const posable = (joint: UsdJoint) =>
	joint.enabled && (joint.kind === "revolute" || joint.kind === "prismatic") && joint.body1 !== null;

const AXES = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };

/**
 * Poses the bodies joints connect, kinematically. A joint at `value` moves its body1, relative to its body0, by the joint's motion
 * from where the authored poses have it (`rest`) about or along its frame's axis; the bodies past it in the chain move with it.
 * Meshes keep their authored matrices as the rest pose. Joints and values are in public units (degrees, meters).
 */
export function createPoser(
	root: THREE.Group,
	joints: readonly UsdJoint[],
	bodies: readonly UsdRigidBody[],
	frames: readonly UsdFrame[],
	metersPerUnit: number,
): Pick<
	LoadResult,
	"joints" | "setJointPositions" | "resetJointPositions" | "getJointPositions" | "getJointRange" | "getWorldMatrix"
> {
	const values = new Map<string, number>();
	let state: ReturnType<typeof prepare> | null = null;
	// Each body's move from its rest pose, once anything has been posed.
	let deltas = new Map<string, THREE.Matrix4>();

	// Built on first use, once every mesh has streamed in.
	function prepare() {
		const bodyPaths = bodies.map((b) => b.path).sort((a, b) => b.length - a.length);
		const ownerOf = (path: string) => bodyPaths.find((b) => path === b || path.startsWith(b + "/"));
		const targets = new Map<string, Target[]>();
		// Where each prim `getWorldMatrix` can read is in the authored pose, and the body that moves it.
		const places = new Map<string, { body: string; rest: THREE.Matrix4 }>();
		const place = (path: string, body: string, rest: THREE.Matrix4) => places.set(path, { body, rest });
		const add = (path: string, target: Target) => {
			const body = ownerOf(path);
			if (body) {
				targets.set(body, [...(targets.get(body) ?? []), target]);
				place(path, body, target.rest);
			}
		};
		for (const { path, world } of bodies) {
			place(path, path, new THREE.Matrix4().fromArray(world));
		}
		for (const { path, body, world } of frames) {
			place(path, body, new THREE.Matrix4().fromArray(world));
		}
		const matrix = new THREE.Matrix4();
		for (const child of root.children) {
			if (child instanceof THREE.InstancedMesh) {
				(child.userData.paths as string[]).forEach((path, index) => {
					child.getMatrixAt(index, matrix);
					add(path, { mesh: child, index, rest: matrix.clone() });
				});
			} else if (child instanceof THREE.Mesh) {
				add(child.name, { mesh: child, index: null, rest: child.matrix.clone() });
			}
		}
		// Joints that move a body, by the body they hang from; the world is "".
		const children = new Map<string, { joint: UsdJoint; body: string; frame: THREE.Matrix4 }[]>();
		const moved = new Set<string>();
		for (const joint of joints) {
			if (!joint.enabled || !joint.body1 || !["revolute", "prismatic", "fixed"].includes(joint.kind)) {
				continue;
			}
			const parent = joint.body0 ?? "";
			const edge = { joint, body: joint.body1, frame: new THREE.Matrix4().fromArray(joint.frame0) };
			children.set(parent, [...(children.get(parent) ?? []), edge]);
			moved.add(joint.body1);
		}
		// A ball joint cannot be posed, but a body only it holds still rides along, unless that would close a loop.
		const carries = (from: string, to: string) => {
			const reached = new Set([from]);
			for (const body of reached) {
				children.get(body)?.forEach((edge) => reached.add(edge.body));
			}
			return reached.has(to);
		};
		for (const joint of joints) {
			const { body0, body1, enabled, kind } = joint;
			if (kind === "spherical" && enabled && body0 && body1 && !moved.has(body1) && !carries(body1, body0)) {
				const edge = { joint, body: body1, frame: new THREE.Matrix4().fromArray(joint.frame0) };
				children.set(body0, [...(children.get(body0) ?? []), edge]);
				moved.add(body1);
			}
		}
		// The walk starts from whatever no joint moves: the world, static bodies,
		// and prims a joint hangs from that are not rigid bodies.
		const roots = [...new Set(["", ...bodies.map((b) => b.path), ...children.keys()])].filter((b) => !moved.has(b));
		return { targets, places, children, roots };
	}

	const motion = new THREE.Matrix4();
	const inverse = new THREE.Matrix4();
	function jointMotion(joint: UsdJoint, out: THREE.Matrix4) {
		out.identity();
		if (joint.kind !== "revolute" && joint.kind !== "prismatic") {
			return out;
		}
		const delta = (values.get(joint.path) ?? joint.rest) - joint.rest;
		if (joint.kind === "revolute") {
			return out.makeRotationAxis(AXES[joint.axis], THREE.MathUtils.degToRad(delta));
		}
		const along = AXES[joint.axis].clone().multiplyScalar(delta / (metersPerUnit || 1));
		return out.makeTranslation(along.x, along.y, along.z);
	}

	function apply() {
		state ??= prepare();
		const { targets, children, roots } = state;
		// Each body's move from its rest pose: its parent's, then the joint's
		// motion about the joint frame (frame · motion · frame⁻¹).
		deltas = new Map();
		const queue = roots.map((body) => ({ body, delta: new THREE.Matrix4() }));
		for (let next = queue.shift(); next; next = queue.shift()) {
			const { body, delta } = next;
			if (deltas.has(body)) {
				continue; // A loop closure: the first path to a body wins.
			}
			deltas.set(body, delta);
			for (const edge of children.get(body) ?? []) {
				queue.push({
					body: edge.body,
					delta: delta
						.clone()
						.multiply(edge.frame)
						.multiply(jointMotion(edge.joint, motion))
						.multiply(inverse.copy(edge.frame).invert()),
				});
			}
		}
		const touched = new Set<THREE.Mesh>();
		const placed = new THREE.Matrix4();
		for (const [body, list] of targets) {
			const delta = deltas.get(body);
			if (!delta) {
				continue;
			}
			for (const { mesh, index, rest } of list) {
				placed.multiplyMatrices(delta, rest);
				if (index === null) {
					mesh.matrix.copy(placed);
					mesh.matrixWorldNeedsUpdate = true;
				} else {
					(mesh as THREE.InstancedMesh).setMatrixAt(index, placed);
					touched.add(mesh);
				}
			}
		}
		for (const mesh of touched as Set<THREE.InstancedMesh>) {
			mesh.instanceMatrix.needsUpdate = true;
			// Recomputed when next culled, around where the instances are now.
			mesh.boundingSphere = null;
			mesh.boundingBox = null;
		}
	}

	const movable = joints.filter(posable);
	const byPath = new Map(movable.map((j) => [j.path, j]));
	const followers = new Map<string, UsdJoint[]>();
	for (const joint of movable) {
		const reference = (joint.mimic ?? joint.coupling)?.reference;
		if (reference) {
			followers.set(reference, [...(followers.get(reference) ?? []), joint]);
		}
	}
	// The joint each mimic takes along when set, but for a link that would close a loop: one joint of the loop leads the others.
	const references = new Map<UsdJoint, UsdJoint>();
	for (const joint of movable) {
		const reference = joint.mimic?.gearing ? byPath.get(joint.mimic.reference) : undefined;
		let above = reference;
		while (above && above !== joint) {
			above = references.get(above);
		}
		if (reference && !above) {
			references.set(joint, reference);
		}
	}
	const valueOf = (joint: UsdJoint) => values.get(joint.path) ?? joint.rest;

	// The authored pose can lie outside the limits: it stays reachable.
	function rangeOf(joint: UsdJoint): [number | null, number | null] {
		if (joint.kind !== "revolute" && joint.kind !== "prismatic") {
			return [null, null];
		}
		const { lower, upper, rest } = joint;
		return [lower === null ? null : Math.min(lower, rest), upper === null ? null : Math.max(upper, rest)];
	}
	function clamp(joint: UsdJoint, value: number) {
		const [lower, upper] = rangeOf(joint);
		return Math.min(upper ?? Infinity, Math.max(lower ?? -Infinity, value));
	}

	/** The joint to move to put `joint` at `value`: itself, or the one its mimic chain starts from. Null if `positions` sets a joint it follows. */
	function leaderOf(joint: UsdJoint, value: number, positions: Readonly<Record<string, number>>) {
		value = clamp(joint, value);
		while (joint.mimic) {
			const next = references.get(joint);
			if (!next) {
				break;
			}
			if (Object.hasOwn(positions, next.path)) {
				return null;
			}
			value = clamp(next, -(value + joint.mimic.offset) / joint.mimic.gearing);
			joint = next;
		}
		return { joint, value };
	}

	/** Where the joint it follows, at `value`, puts `joint`. */
	function followedValue({ mimic, coupling }: UsdJoint, value: number) {
		if (mimic) {
			return -(mimic.gearing * value + mimic.offset);
		}
		const { scale, offset, lower, upper } = coupling as NonNullable<UsdJoint["coupling"]>;
		return Math.min(upper, Math.max(lower, scale * value + offset));
	}

	return {
		joints: movable,
		setJointPositions(positions) {
			// Checked before any is set, so a bad entry moves nothing.
			const moves = new Map<UsdJoint, number>();
			// Joints given a position through a mimic: it follows even if they are there already, as it may be authored out of step.
			const led = new Set<UsdJoint>();
			for (const [path, value] of Object.entries(positions)) {
				const joint = byPath.get(path);
				if (!joint) {
					throw new Error(
						joints.some((j) => j.path === path)
							? `${path} cannot be posed: only enabled revolute and prismatic joints with a body1 can`
							: `no joint at ${path}`,
					);
				}
				if (!Number.isFinite(value)) {
					throw new RangeError(`a joint position must be a finite number, got ${value}`);
				}
				const leader = leaderOf(joint, value, positions);
				if (leader) {
					moves.set(leader.joint, leader.value);
					if (leader.joint !== joint) {
						led.add(leader.joint);
					}
				}
			}
			const before = new Map(values);
			for (const [joint, value] of moves) {
				values.set(joint.path, value);
			}
			// Only a joint that moves takes its followers along: a lid opened by hand stays open while its pedal rests.
			const settled = new Set(moves.keys());
			for (const joint of settled) {
				const moved = valueOf(joint) !== (before.get(joint.path) ?? joint.rest);
				for (const follower of followers.get(joint.path) ?? []) {
					// A settled one was set in this call, or already followed in a loop of links.
					if (settled.has(follower) || !(moved || (follower.mimic && led.has(joint)))) {
						continue;
					}
					values.set(follower.path, clamp(follower, followedValue(follower, valueOf(joint))));
					settled.add(follower);
					if (follower.mimic && led.has(joint)) {
						led.add(follower);
					}
				}
			}
			apply();
		},
		getJointRange(path) {
			const joint = byPath.get(path);
			return joint ? rangeOf(joint) : null;
		},
		getJointPositions() {
			return Object.fromEntries(movable.map((j) => [j.path, valueOf(j)]));
		},
		getWorldMatrix(path) {
			state ??= prepare();
			const place = state.places.get(path);
			if (!place) {
				return null;
			}
			const matrix = place.rest.clone();
			const delta = deltas.get(place.body);
			if (delta) {
				matrix.premultiply(delta);
			}
			root.updateWorldMatrix(true, false);
			return matrix.premultiply(root.matrixWorld);
		},
		resetJointPositions() {
			values.clear();
			if (state) {
				apply();
			}
		},
	};
}
