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
): Pick<LoadResult, "joints" | "setJointPositions" | "resetJointPositions" | "getJointPositions" | "getWorldMatrix"> {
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

	return {
		joints: movable,
		setJointPositions(positions) {
			// The authored pose can lie outside the limits: it stays reachable.
			const clamp = (j: UsdJoint, v: number) =>
				j.kind === "revolute" || j.kind === "prismatic"
					? Math.min(Math.max(j.upper ?? Infinity, j.rest), Math.max(Math.min(j.lower ?? -Infinity, j.rest), v))
					: v;
			// Checked before any is set, so a bad entry moves nothing.
			const moves = Object.entries(positions).map(([path, value]) => {
				const joint = joints.find((j) => j.path === path);
				if (!joint) {
					throw new Error(`no joint at ${path}`);
				}
				if (!posable(joint)) {
					throw new Error(`${path} cannot be posed: only enabled revolute and prismatic joints with a body1 can`);
				}
				if (!Number.isFinite(value)) {
					throw new RangeError(`a joint position must be a finite number, got ${value}`);
				}
				return { joint, value: clamp(joint, value) };
			});
			for (const { joint, value } of moves) {
				values.set(joint.path, value);
			}
			// After every value is set: a mimic joint follows its reference even when both are given.
			for (const { joint, value } of moves) {
				for (const follower of movable) {
					if (follower.mimic?.reference === joint.path) {
						values.set(follower.path, clamp(follower, -(follower.mimic.gearing * value + follower.mimic.offset)));
					} else if (follower.coupling?.reference === joint.path && !Object.hasOwn(positions, follower.path)) {
						// A saved pose can have an independently opened lid, even when it also sets the pedal.
						const { scale, offset, lower, upper } = follower.coupling;
						const target = Math.min(upper, Math.max(lower, scale * value + offset));
						values.set(follower.path, clamp(follower, target));
					}
				}
			}
			apply();
		},
		getJointPositions() {
			return Object.fromEntries(movable.map((j) => [j.path, values.get(j.path) ?? j.rest]));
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
