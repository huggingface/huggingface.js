// The built WASM module through its wasm-bindgen glue, with no JavaScript loader around it.
import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh } from "three";
import { createPoser } from "../src/pose.js";
import { initSync, UsdLoader } from "../wasm/usd_wasm.js";

initSync({ module: readFileSync(new URL("../wasm/usd_wasm_bg.wasm", import.meta.url)) });

test("a fixture composes into a scene of two quads sharing one texture", () => {
	const root = "https://example.test/uv_set.usda";
	const loader = new UsdLoader();
	assert.deepEqual(loader.addLayer(root, readFileSync(new URL("../fixtures/uv_set.usda", import.meta.url))), []);
	assert.deepEqual(loader.compose(root, 1000), []);

	const scene = loader.takeScene();
	const meta = JSON.parse(scene.meta());
	assert.equal(meta.upAxis, "Y");
	assert.equal(meta.geometryCount, 2);
	assert.equal(meta.instances.length, 2);
	const { path, uvSet } = meta.materials[0].maps.emissiveColor;
	assert.deepEqual([path, uvSet], ["https://example.test/quadrants.png", "custom"]);

	for (const index of [0, 1]) {
		assert.ok(scene.read(index, 1000));
		assert.equal(scene.positions().length, 4 * 3);
		assert.equal(scene.indices16().length, 2 * 3);
	}
	scene.finish();
	scene.free();
	loader.free();
});

test("a SimReady pedal lifts the lid, but the lid can move independently", () => {
	const loader = new UsdLoader();
	const root = "https://example.test/coupling.usda";
	loader.addLayer(root, readFileSync(new URL("../fixtures/coupling.usda", import.meta.url)));
	loader.compose(root, 1000);
	const scene = loader.takeScene();
	const { physics, metersPerUnit } = JSON.parse(scene.meta());
	scene.free();
	loader.free();
	assert.equal(physics.joints.find((j) => j.path === "/Bin/Press").coupling, null);
	const pose = createPoser(new Group(), physics.joints, physics.bodies, physics.frames, metersPerUnit);
	const rest = pose.getWorldMatrix("/Bin/Lid");
	pose.setJointPositions({ "/Bin/Press": 5 });
	assert.equal(pose.getJointPositions()["/Bin/Lift"], 29);
	assert.ok(!pose.getWorldMatrix("/Bin/Lid").equals(rest));
	pose.setJointPositions({ "/Bin/Press": 15 });
	assert.equal(pose.getJointPositions()["/Bin/Lift"], 80);
	pose.setJointPositions({ "/Bin/Lift": 40 });
	const saved = pose.getJointPositions();
	assert.deepEqual(saved, { "/Bin/Press": 15, "/Bin/Lift": 40 });
	pose.setJointPositions({ "/Bin/Press": 15 });
	assert.deepEqual(pose.getJointPositions(), saved, "a pedal that does not move leaves the lid");
	pose.resetJointPositions();
	assert.deepEqual(pose.getJointPositions(), { "/Bin/Press": 0, "/Bin/Lift": 0 });
	pose.setJointPositions(saved);
	assert.deepEqual(pose.getJointPositions(), saved);
});

const FRAME = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const body = (path) => ({ path, world: FRAME });
const joint = (path, kind, body0, body1, rest = {}) => ({
	path,
	kind,
	body0,
	body1,
	axis: "Z",
	enabled: true,
	frame0: FRAME,
	frame1: FRAME,
	rest: 0,
	mimic: null,
	coupling: null,
	...rest,
});

test("an authored pose outside a joint's limits stays reachable", () => {
	const elbow = joint("/Elbow", "revolute", null, "/Arm", { lower: -174, upper: -9 });
	const pose = createPoser(new Group(), [elbow], [body("/Arm")], [], 1);
	const reached = (value) => (pose.setJointPositions({ "/Elbow": value }), pose.getJointPositions()["/Elbow"]);
	assert.deepEqual([-200, -50, 0, 30].map(reached), [-174, -50, 0, 0]);
	assert.deepEqual(pose.getJointRange("/Elbow"), [-174, 0]);
	assert.equal(pose.getJointRange("/Arm"), null);
});

test("a body held only by a ball joint rides along, without closing a loop", () => {
	const joints = [
		joint("/Screw", "revolute", null, "/Spindle", { lower: null, upper: null }),
		joint("/Swivel", "spherical", "/Spindle", "/Pad"),
	];
	const bodies = [body("/Spindle"), body("/Pad")];
	const moves = (all) => {
		const pose = createPoser(new Group(), all, bodies, [], 1);
		const rest = pose.getWorldMatrix("/Pad");
		pose.setJointPositions({ "/Screw": 90 });
		return !pose.getWorldMatrix("/Pad").equals(rest);
	};
	assert.ok(moves(joints));
	// The pad already carries the spindle: the ball joint back to it must not leave both without a root.
	assert.equal(
		moves([joint("/Screw", "revolute", "/Pad", "/Spindle", { lower: null, upper: null }), joints[1]]),
		false,
	);
});

const mimic = (reference, gearing) => ({ mimic: { reference, gearing, offset: 0 } });
const poser = (joints) =>
	createPoser(
		new Group(),
		joints,
		joints.map((j) => body(j.body1)),
		[],
		1,
	);
const hinge = (name, rest) => joint(name, "revolute", null, `${name}Body`, { lower: -90, upper: 90, ...rest });

test("linked joints move together down a chain, whichever one is set", () => {
	const pose = poser([hinge("/A"), hinge("/B", mimic("/A", -2)), hinge("/C", mimic("/B", -2))]);
	const set = (positions) => {
		pose.resetJointPositions();
		pose.setJointPositions(positions);
		return Object.values(pose.getJointPositions());
	};
	assert.deepEqual(set({ "/A": 5 }), [5, 10, 20]);
	assert.deepEqual(set({ "/B": 10 }), [5, 10, 20]);
	assert.deepEqual(set({ "/C": 20 }), [5, 10, 20]);
	assert.deepEqual(set({ "/C": 60, "/A": 5 }), [5, 10, 20], "a joint further up the chain wins");
	assert.deepEqual(set({ "/C": 500 }), [22.5, 45, 90], "the end of the chain stops at its own limit");
	const saved = pose.getJointPositions();
	pose.resetJointPositions();
	pose.setJointPositions(saved);
	assert.deepEqual(pose.getJointPositions(), saved);
});

test("a chain runs through a one-way coupling, and only down it", () => {
	const coupling = { reference: "/Pedal", scale: 4, offset: 0, lower: 0, upper: 80 };
	const pose = poser([hinge("/Pedal"), hinge("/Lid", { coupling }), hinge("/Damper", mimic("/Lid", 1))]);
	pose.setJointPositions({ "/Pedal": 10 });
	assert.deepEqual(Object.values(pose.getJointPositions()), [10, 40, -40]);
	pose.setJointPositions({ "/Damper": -60 });
	assert.deepEqual(Object.values(pose.getJointPositions()), [10, 60, -60]);
});

test("links in a loop, to a missing joint or with no gearing still pose", () => {
	const pose = poser([
		hinge("/A", mimic("/B", -1)),
		hinge("/B", mimic("/A", -1)),
		hinge("/Lost", mimic("/Gone", -1)),
		hinge("/Still", mimic("/A", 0)),
	]);
	pose.setJointPositions({ "/A": 10, "/Lost": 20 });
	const saved = pose.getJointPositions();
	assert.deepEqual([saved["/A"], saved["/B"], saved["/Lost"]], [10, 10, 20]);
	pose.resetJointPositions();
	pose.setJointPositions(saved);
	assert.deepEqual(pose.getJointPositions(), saved);
});

test("a mimic joint authored out of step with its reference can still be set", () => {
	const lid = { coupling: { reference: "/A", scale: 1, offset: 0, lower: 0, upper: 80 } };
	const pose = poser([hinge("/A", { rest: 10 }), hinge("/B", { ...mimic("/A", -1), rest: 30 }), hinge("/Lid", lid)]);
	const saved = pose.getJointPositions();
	pose.setJointPositions(saved);
	assert.deepEqual(pose.getJointPositions(), saved, "the authored pose stays as it is");
	pose.setJointPositions({ "/Lid": 40 });
	pose.setJointPositions({ "/B": 10 });
	assert.deepEqual(pose.getJointPositions(), { "/A": 10, "/B": 10, "/Lid": 40 });
});

test("setting a mimic joint leaves what hangs past a coupled joint that does not move", () => {
	const lid = { coupling: { reference: "/A", scale: 1, offset: 0, lower: 0, upper: 0 } };
	const pose = poser([
		hinge("/A"),
		hinge("/B", mimic("/A", -1)),
		hinge("/Lid", lid),
		hinge("/Damper", { ...mimic("/Lid", -1), rest: 30 }),
	]);
	pose.setJointPositions({ "/B": 20 });
	assert.deepEqual(pose.getJointPositions(), { "/A": 20, "/B": 20, "/Lid": 0, "/Damper": 30 });
});

test("a preview says where bodies would go and moves nothing", () => {
	const arm = hinge("/A");
	const pose = poser([arm, hinge("/B", { body0: "/ABody" })]);
	pose.setJointPositions({ "/A": 10 });
	const before = pose.getWorldMatrix("/BBody");
	const preview = pose.previewJointPositions({ "/A": 45 });
	assert.deepEqual(pose.getJointPositions(), { "/A": 10, "/B": 0 });
	assert.deepEqual(pose.getWorldMatrix("/BBody"), before);
	pose.setJointPositions({ "/A": 45 });
	for (const path of ["/ABody", "/BBody"]) {
		assert.deepEqual(preview.get(path), pose.getWorldMatrix(path));
	}
	assert.throws(() => pose.previewJointPositions({ "/Nope": 1 }), /no joint at/);
});

test("a joint's frame moves with the body it hangs from", () => {
	const frame0 = new Matrix4().makeTranslation(1, 0, 0).toArray();
	const pose = poser([hinge("/A"), hinge("/B", { body0: "/ABody", frame0, frame1: frame0 })]);
	pose.setJointPositions({ "/A": 90 });
	const { elements } = pose.getWorldMatrix("/B");
	assert.ok(Math.abs(elements[12]) < 1e-9 && Math.abs(elements[13] - 1) < 1e-9, `${elements}`);
});

test("a joint moves its own bodies and those linked to it; parts and grabs follow the same tree", () => {
	const joints = [
		hinge("/Left"),
		hinge("/Right", mimic("/Left", 1)),
		joint("/Tip", "fixed", "/RightBody", "/TipBody"),
		hinge("/Free"),
	];
	const root = new Group();
	const mesh = new Mesh(new BoxGeometry());
	mesh.name = "/TipBody/Mesh";
	const bolts = new InstancedMesh(new BoxGeometry(), undefined, 2);
	bolts.userData.paths = ["/LeftBody/Bolt", "/Table/Bolt"];
	root.add(mesh, bolts);
	const pose = createPoser(
		root,
		joints,
		joints.map((j) => body(j.body1)),
		[],
		1,
	);
	assert.deepEqual(pose.getMovedBodies("/Left"), { own: ["/LeftBody"], linked: ["/RightBody", "/TipBody"] });
	assert.deepEqual(pose.getMovedBodies("/Right"), { own: ["/RightBody", "/TipBody"], linked: ["/LeftBody"] });
	assert.equal(pose.getMovedBodies("/Tip"), null);
	assert.equal(pose.getParts("/TipBody")[0].joint.path, "/Right");
	assert.deepEqual(
		pose.getParts("/TipBody").map((p) => [p.path, p.mesh, p.instanceId]),
		[["/TipBody/Mesh", mesh, null]],
	);
	assert.deepEqual(
		pose.getParts().map((p) => [p.path, p.body, p.instanceId]),
		[
			["/TipBody/Mesh", "/TipBody", null],
			["/LeftBody/Bolt", "/LeftBody", 0],
			["/Table/Bolt", null, 1],
		],
	);
});
