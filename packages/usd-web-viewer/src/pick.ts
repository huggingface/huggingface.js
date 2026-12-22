import * as THREE from "three";
import type { UsdPart } from "./types.js";

const VERTEX = /* glsl */ `
	uniform float firstId;
	flat varying float id;
	void main() {
		vec4 local = vec4(position, 1.0);
		id = firstId;
		#ifdef USE_INSTANCING
			local = instanceMatrix * local;
			id += float(gl_InstanceID);
		#endif
		gl_Position = projectionMatrix * modelViewMatrix * local;
	}`;
// The id or the depth, over the 8-bit channels of a target every device can render to and read.
const FRAGMENT = /* glsl */ `
	uniform bool depth;
	flat varying float id;
	void main() {
		vec4 digits = fract(gl_FragCoord.z * vec4(1.0, 255.0, 65025.0, 16581375.0));
		gl_FragColor = depth
			? digits - digits.yzww * vec4(vec3(1.0 / 255.0), 0.0)
			: vec4(mod(floor(id / vec3(1.0, 256.0, 65536.0)), 256.0) / 255.0, 1.0);
	}`;

/**
 * Finds the mesh drawn at a point of the canvas. The meshes' vertices live only on the GPU, where `THREE.Raycaster` cannot reach
 * them: this renders the one pixel under the pointer with stand-ins that share their geometry.
 */
export function createPicker(
	root: THREE.Group,
	parts: readonly UsdPart[],
): {
	/** At `x`, `y` in CSS pixels of the canvas. */
	pick(
		renderer: THREE.WebGLRenderer,
		camera: THREE.PerspectiveCamera,
		x: number,
		y: number,
	): { part: UsdPart; point: THREE.Vector3 } | null;
	dispose(): void;
} {
	const depth = { value: false };
	const target = new THREE.WebGLRenderTarget(1, 1);
	const scene = new THREE.Scene();
	const standIns = new Map<THREE.Mesh, THREE.Mesh>();
	parts.forEach(({ mesh }, index) => {
		if (standIns.has(mesh)) {
			return; // Another instance of it: a mesh's instances are listed together, in order.
		}
		const material = new THREE.ShaderMaterial({
			uniforms: { firstId: { value: index + 1 }, depth },
			vertexShader: VERTEX,
			fragmentShader: FRAGMENT,
			side: THREE.DoubleSide,
			blending: THREE.NoBlending,
		});
		let standIn = new THREE.Mesh(mesh.geometry, material);
		if (mesh instanceof THREE.InstancedMesh) {
			const instanced = new THREE.InstancedMesh(mesh.geometry, material, 0);
			instanced.count = mesh.count;
			instanced.instanceMatrix = mesh.instanceMatrix;
			standIn = instanced;
		}
		standIn.frustumCulled = false;
		standIn.matrixAutoUpdate = false;
		standIn.matrixWorldAutoUpdate = false;
		standIns.set(mesh, standIn);
		scene.add(standIn);
	});
	const pixel = new Uint8Array(4);

	return {
		pick(renderer, camera, x, y) {
			root.updateWorldMatrix(true, true);
			for (const [mesh, standIn] of standIns) {
				standIn.visible = mesh.visible;
				standIn.matrixWorld.copy(mesh.matrixWorld);
			}
			// The pixel centered on (x, y) of what the camera shows, which may itself be an offset view.
			const { x: width, y: height } = renderer.getSize(new THREE.Vector2());
			const shown = camera.view?.enabled
				? camera.view
				: { fullWidth: width, fullHeight: height, offsetX: 0, offsetY: 0, width, height };
			const [w, h] = [shown.width / width, shown.height / height];
			const eye = new THREE.PerspectiveCamera().copy(camera, false);
			camera.updateWorldMatrix(true, false);
			camera.matrixWorld.decompose(eye.position, eye.quaternion, eye.scale);
			eye.setViewOffset(
				shown.fullWidth,
				shown.fullHeight,
				shown.offsetX + (x - 0.5) * w,
				shown.offsetY + (y - 0.5) * h,
				w,
				h,
			);
			const previous = renderer.getRenderTarget();
			const clearColor = renderer.getClearColor(new THREE.Color());
			const clearAlpha = renderer.getClearAlpha();
			const read = (asDepth: boolean) => {
				depth.value = asDepth;
				renderer.setRenderTarget(target);
				renderer.setClearColor(0x000000, 0);
				renderer.clear();
				renderer.render(scene, eye);
				renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
				return [...pixel];
			};
			try {
				const [r, g, b] = read(false);
				const part = parts[r + g * 256 + b * 65536 - 1];
				if (!part) {
					return null;
				}
				const [d0, d1, d2, d3] = read(true);
				const z = d0 / 255 + d1 / 255 / 255 + d2 / 255 / 65025 + d3 / 255 / 16581375;
				return { part, point: new THREE.Vector3(0, 0, z * 2 - 1).unproject(eye) };
			} finally {
				renderer.setRenderTarget(previous);
				renderer.setClearColor(clearColor, clearAlpha);
			}
		},
		dispose() {
			target.dispose();
			for (const standIn of standIns.values()) {
				(standIn.material as THREE.Material).dispose();
			}
		},
	};
}
