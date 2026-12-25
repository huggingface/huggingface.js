import * as THREE from "three";
import type { LoadResult, UsdFrame, UsdJoint, UsdPart, UsdRigidBody } from "./types.js";

interface Target extends UsdPart {
	rest: THREE.Matrix4;
}

/** A joint that moves a body, and its frame in the authored pose. */
interface Edge {
	joint: UsdJoint;
	body: string;
	frame: THREE.Matrix4;
}

/** What moves a body: the joint it hangs from, and the body on the joint's other side. */
interface Hold {
	edge: Edge;
	parent: string;
}

/** What `setJointPositions` can move: an enabled revolute or prismatic joint that moves a body. */
type PosableJoint = Extract<UsdJoint, { kind: "revolute" | "prismatic" }>;
const posable = (joint: UsdJoint): joint is PosableJoint =>
	joint.enabled && (joint.kind === "revolute" || joint.kind === "prismatic") && joint.body1 !== null;

const AXES = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };

function append<K, V>(lists: Map<K, V[]>, key: K, value: V) {
	const list = lists.get(key);
	if (list) {
		list.push(value);
	} else {
		lists.set(key, [value]);
	}
}

/** Every body after the one it hangs from, with what holds it: null where a chain starts. */
function walkJoints(joints: readonly UsdJoint[], bodies: readonly UsdRigidBody[]): Map<string, Hold | null> {
	// Joints that move a body, by the body they hang from; the world is "".
	const children = new Map<string, Edge[]>();
	const moved = new Set<string>();
	const hang = (joint: UsdJoint, body: string) => {
		append(children, joint.body0 ?? "", { joint, body, frame: new THREE.Matrix4().fromArray(joint.frame0) });
		moved.add(body);
	};
	for (const joint of joints) {
		if (joint.enabled && joint.body1 && ["revolute", "prismatic", "fixed"].includes(joint.kind)) {
			hang(joint, joint.body1);
		}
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
			hang(joint, body1);
		}
	}
	// The walk starts from whatever no joint moves: the world, static bodies,
	// and prims a joint hangs from that are not rigid bodies.
	const roots = [...new Set(["", ...bodies.map((b) => b.path), ...children.keys()])].filter((b) => !moved.has(b));
	// The first path to a body wins: a second one closes a loop.
	const walk = new Map<string, Hold | null>();
	const queue: { body: string; hold: Hold | null }[] = roots.map((body) => ({ body, hold: null }));
	for (const { body, hold } of queue) {
		if (!walk.has(body)) {
			walk.set(body, hold);
			children.get(body)?.forEach((edge) => queue.push({ body: edge.body, hold: { edge, parent: body } }));
		}
	}
	return walk;
}

/** The nearest joint above a body that can be posed. */
function jointAbove(walk: ReadonlyMap<string, Hold | null>, body: string): PosableJoint | null {
	for (let hold = walk.get(body); hold; hold = walk.get(hold.parent)) {
		if (posable(hold.edge.joint)) {
			return hold.edge.joint;
		}
	}
	return null;
}

/** Every mesh drawn under `root`, where it is now. */
function collectTargets(
	root: THREE.Group,
	bodies: readonly UsdRigidBody[],
	walk: ReadonlyMap<string, Hold | null>,
): Target[] {
	// Longest first: a mesh belongs to the nearest body above it.
	const owners = bodies
		.map(({ path }) => ({ path, joint: jointAbove(walk, path) }))
		.sort((a, b) => b.path.length - a.path.length);
	const targets: Target[] = [];
	const add = (path: string, mesh: THREE.Mesh, instanceId: number | null, rest: THREE.Matrix4) => {
		const owner = owners.find((o) => path === o.path || path.startsWith(o.path + "/"));
		targets.push({ path, body: owner?.path ?? null, joint: owner?.joint ?? null, mesh, instanceId, rest });
	};
	for (const child of root.children) {
		if (child instanceof THREE.InstancedMesh) {
			(child.userData.paths as string[]).forEach((path, index) => {
				const rest = new THREE.Matrix4();
				child.getMatrixAt(index, rest);
				add(path, child, index, rest);
			});
		} else if (child instanceof THREE.Mesh) {
			add(child.name, child, null, child.matrix.clone());
		}
	}
	return targets;
}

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
): Omit<LoadResult, "root" | "info" | "complete" | "dispose"> {
	let values: ReadonlyMap<string, number> = new Map();
	let state: ReturnType<typeof prepare> | null = null;
	// Each body's move from its rest pose, once anything has been posed.
	let deltas = new Map<string, THREE.Matrix4>();

	function prepare() {
		const walk = walkJoints(joints, bodies);
		const parts = collectTargets(root, bodies, walk);
		const targets = new Map<string, Target[]>();
		// Where each prim `getWorldMatrix` can read is in the authored pose, and the body that moves it.
		const places = new Map<string, { body: string; rest: THREE.Matrix4 }>();
		for (const { path, world } of bodies) {
			places.set(path, { body: path, rest: new THREE.Matrix4().fromArray(world) });
		}
		for (const { path, body0, frame0 } of joints) {
			places.set(path, { body: body0 ?? "", rest: new THREE.Matrix4().fromArray(frame0) });
		}
		for (const { path, body, world } of frames) {
			places.set(path, { body, rest: new THREE.Matrix4().fromArray(world) });
		}
		for (const part of parts) {
			if (part.body !== null) {
				append(targets, part.body, part);
				places.set(part.path, { body: part.body, rest: part.rest });
			}
		}
		return { parts, targets, places, walk };
	}
	// Built on first use, once every mesh has streamed in.
	const prepared = () => (state ??= prepare());

	const valueOf = (joint: UsdJoint, positions = values) => positions.get(joint.path) ?? joint.rest;

	const motion = new THREE.Matrix4();
	const inverse = new THREE.Matrix4();
	function jointMotion(joint: UsdJoint, positions: ReadonlyMap<string, number>, out: THREE.Matrix4) {
		out.identity();
		if (!posable(joint)) {
			return out;
		}
		const delta = valueOf(joint, positions) - joint.rest;
		if (joint.kind === "revolute") {
			return out.makeRotationAxis(AXES[joint.axis], THREE.MathUtils.degToRad(delta));
		}
		const along = AXES[joint.axis].clone().multiplyScalar(delta / (metersPerUnit || 1));
		return out.makeTranslation(along.x, along.y, along.z);
	}

	/** Each body's move from its rest pose: its parent's, then the joint's motion about the joint frame (frame · motion · frame⁻¹). */
	function deltasAt(positions: ReadonlyMap<string, number>) {
		const moves = new Map<string, THREE.Matrix4>();
		for (const [body, hold] of prepared().walk) {
			const delta = new THREE.Matrix4();
			if (hold) {
				const { joint, frame } = hold.edge;
				delta
					.copy(moves.get(hold.parent) as THREE.Matrix4)
					.multiply(frame)
					.multiply(jointMotion(joint, positions, motion))
					.multiply(inverse.copy(frame).invert());
			}
			moves.set(body, delta);
		}
		return moves;
	}

	function apply() {
		const { targets } = prepared();
		deltas = deltasAt(values);
		const touched = new Set<THREE.Mesh>();
		const placed = new THREE.Matrix4();
		for (const [body, list] of targets) {
			const delta = deltas.get(body);
			if (!delta) {
				continue;
			}
			for (const { mesh, instanceId, rest } of list) {
				placed.multiplyMatrices(delta, rest);
				if (instanceId === null) {
					mesh.matrix.copy(placed);
					mesh.matrixWorldNeedsUpdate = true;
				} else {
					(mesh as THREE.InstancedMesh).setMatrixAt(instanceId, placed);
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
	const followers = new Map<string, PosableJoint[]>();
	for (const joint of movable) {
		const reference = (joint.mimic ?? joint.coupling)?.reference;
		if (reference) {
			append(followers, reference, joint);
		}
	}
	// The joint each mimic takes along when set, but for a link that would close a loop: one joint of the loop leads the others.
	const references = new Map<PosableJoint, PosableJoint>();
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

	// The authored pose can lie outside the limits: it stays reachable.
	function rangeOf(joint: PosableJoint): [number | null, number | null] {
		const { lower, upper, rest } = joint;
		return [lower === null ? null : Math.min(lower, rest), upper === null ? null : Math.max(upper, rest)];
	}
	function clamp(joint: PosableJoint, value: number) {
		const [lower, upper] = rangeOf(joint);
		return Math.min(upper ?? Infinity, Math.max(lower ?? -Infinity, value));
	}

	/** The joint to move to put `joint` at `value`: itself, or the one its mimic chain starts from. Null if `positions` sets a joint it follows. */
	function leaderOf(joint: PosableJoint, value: number, positions: Readonly<Record<string, number>>) {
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

	/** Where every joint is once `positions` are set. */
	function solve(positions: Readonly<Record<string, number>>): ReadonlyMap<string, number> {
		// Checked before any is set, so a bad entry moves nothing.
		const moves = new Map<PosableJoint, number>();
		// Joints given a position through a mimic: it follows even if they are there already, as it may be authored out of step.
		const led = new Set<PosableJoint>();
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
		const next = new Map(values);
		for (const [joint, value] of moves) {
			next.set(joint.path, value);
		}
		// Only a joint that moves takes its followers along: a lid opened by hand stays open while its pedal rests.
		const settled = new Set(moves.keys());
		for (const joint of settled) {
			const value = valueOf(joint, next);
			const moved = value !== valueOf(joint);
			for (const follower of followers.get(joint.path) ?? []) {
				// A settled one was set in this call, or already followed in a loop of links.
				if (settled.has(follower) || !(moved || (follower.mimic && led.has(joint)))) {
					continue;
				}
				next.set(follower.path, clamp(follower, followedValue(follower, value)));
				settled.add(follower);
				if (follower.mimic && led.has(joint)) {
					led.add(follower);
				}
			}
		}
		return next;
	}

	const inScene = (matrix: THREE.Matrix4) => {
		root.updateWorldMatrix(true, false);
		return matrix.premultiply(root.matrixWorld);
	};

	return {
		joints: movable,
		setJointPositions(positions) {
			values = solve(positions);
			apply();
		},
		previewJointPositions(positions) {
			const moves = deltasAt(solve(positions));
			return new Map(
				bodies.map(({ path, world }) => {
					const matrix = new THREE.Matrix4().fromArray(world);
					return [path, inScene(matrix.premultiply(moves.get(path) ?? new THREE.Matrix4()))];
				}),
			);
		},
		getMovedBodies(path) {
			const joint = byPath.get(path);
			if (!joint) {
				return null;
			}
			// A mimic joint takes its reference along, and everything that follows that.
			const linkedJoints = new Set<UsdJoint>([leaderOf(joint, joint.rest, {})?.joint ?? joint]);
			for (const { path: reference } of linkedJoints) {
				followers.get(reference)?.forEach((follower) => linkedJoints.add(follower));
			}
			const own = new Set<string>();
			const linked = new Set<string>();
			for (const [body, hold] of prepared().walk) {
				if (hold && (hold.edge.joint === joint || own.has(hold.parent))) {
					own.add(body);
				} else if (hold && (linkedJoints.has(hold.edge.joint) || linked.has(hold.parent))) {
					linked.add(body);
				}
			}
			return { own: [...own], linked: [...linked] };
		},
		getParts(body) {
			const { parts, targets } = prepared();
			return body === undefined ? parts : (targets.get(body) ?? []);
		},
		getJointRange(path) {
			const joint = byPath.get(path);
			return joint ? rangeOf(joint) : null;
		},
		getJointPositions() {
			return Object.fromEntries(movable.map((j) => [j.path, valueOf(j)]));
		},
		getWorldMatrix(path) {
			const place = prepared().places.get(path);
			if (!place) {
				return null;
			}
			const matrix = place.rest.clone();
			const delta = deltas.get(place.body);
			if (delta) {
				matrix.premultiply(delta);
			}
			return inScene(matrix);
		},
		resetJointPositions() {
			values = new Map();
			if (state) {
				apply();
			}
		},
	};
}
