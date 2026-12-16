// The built WASM module through its wasm-bindgen glue, with no JavaScript loader around it.
import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Group } from "three";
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
	pose.resetJointPositions();
	assert.deepEqual(pose.getJointPositions(), { "/Bin/Press": 0, "/Bin/Lift": 0 });
	pose.setJointPositions(saved);
	assert.deepEqual(pose.getJointPositions(), saved);
});
