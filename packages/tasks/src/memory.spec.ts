import { describe, expect, it } from "vitest";
import { memoryFit, memoryNeeds, minimumVram, parameterBreakdown } from "./memory.js";
import type { ModelMemory } from "./memory.js";

const GB = 1e9;

/** Qwen/Qwen4-35B-A3B: parameter counts from its safetensors headers, sizes made up */
const qwen4: ModelMemory = {
	engine: "llama.cpp",
	engine_version: "b7123",
	context_length: 262_144,
	parts: [
		{ type: "dense", parameters: 2_316_792_995, placement: "gpu" },
		{
			type: "experts",
			parameters: 32_212_254_720,
			placement: "gpu_or_cpu",
			num_experts: 256,
			num_experts_per_tok: 8,
		},
		{ type: "embedding", parameters: 508_559_360, placement: "cpu" },
		{ type: "ngram", parameters: 20_480_458_752, placement: "disk" },
		{ type: "mtp", parameters: 858_624_768, placement: "skipped" },
	],
	kv_cache: { size_per_token: 25_600 },
	fixed_size: 66_000_000,
	compute_buffer: { size: 88_000_000, size_per_token: 1363 },
	files: [
		{
			path: "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf",
			sizes: { dense: 1.6 * GB, experts: 18.1 * GB, embedding: 0.54 * GB, ngram: 11.5 * GB, mtp: 0.48 * GB },
			auxiliary: ["mmproj-F16.gguf"],
		},
		{
			path: "Qwen4-35B-A3B-Q8_0-00001-of-00004.gguf",
			sizes: { dense: 2.5 * GB, experts: 34.2 * GB, embedding: 0.54 * GB, ngram: 21.8 * GB, mtp: 0.91 * GB },
			auxiliary: ["mmproj-F16.gguf"],
		},
	],
};

const mmproj: ModelMemory = {
	engine: "llama.cpp",
	engine_version: "b7123",
	parts: [{ type: "vision", parameters: 446_571_248, placement: "gpu" }],
	compute_buffer: { size: 0.21 * GB, size_per_token: 0 },
	files: [{ path: "mmproj-F16.gguf", sizes: { vision: 0.9 * GB } }],
};

const memory = [qwen4, mmproj];
const Q4 = "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf";

describe("parameterBreakdown", () => {
	it("splits the lookup tables and the MTP head from the core, and counts the active parameters", () => {
		const safetensors: ModelMemory = {
			...qwen4,
			engine: "transformers",
			parts: [...qwen4.parts, { type: "vision", parameters: 446_571_248, placement: "gpu" }],
		};
		const breakdown = parameterBreakdown(safetensors);
		expect(breakdown.total).toBe(56_823_261_843);
		expect(breakdown.core).toBe(35_484_178_323);
		expect(breakdown.byType.ngram).toBe(20_480_458_752);
		expect(breakdown.byType.mtp).toBe(858_624_768);
		expect(breakdown.moe).toEqual({ numExperts: 256, numExpertsPerTok: 8, active: 4_278_556_563 });
	});

	it("counts an unknown part type in the core", () => {
		const breakdown = parameterBreakdown({
			...qwen4,
			parts: [{ type: "new-cache", parameters: 10, placement: "gpu" }],
		});
		expect(breakdown).toEqual({ total: 10, core: 10, byType: { "new-cache": 10 }, moe: undefined });
	});
});

describe("memoryNeeds", () => {
	it("adds the auxiliary files the engine loads with the model", () => {
		const withMmproj = memoryNeeds(memory, Q4, 4096);
		const without = memoryNeeds([qwen4], Q4, 4096);
		expect(withMmproj?.gpu).toBeCloseTo((without?.gpu ?? 0) + 0.9 * GB + 0.21 * GB);
		expect(withMmproj?.gpu_or_cpu).toBe(18.1 * GB);
		expect(withMmproj?.disk).toBe(11.5 * GB);
		expect(withMmproj?.skipped).toBe(0.48 * GB);
	});

	it("interpolates the engine's measurements", () => {
		const measured: ModelMemory = {
			...qwen4,
			files: [
				{
					path: "measured.gguf",
					sizes: { dense: 1.6 * GB, experts: 18.1 * GB },
					measured: [
						{ context_length: 4096, vram: 20 * GB },
						{ context_length: 32_768, vram: 21 * GB },
					],
				},
			],
		};
		const needs = memoryNeeds([measured], "measured.gguf", 18_432);
		expect((needs?.gpu ?? 0) + (needs?.gpu_or_cpu ?? 0)).toBeCloseTo(20.5 * GB);
	});

	it("returns undefined for an unknown file", () => {
		expect(memoryNeeds(memory, "missing.gguf", 4096)).toBeUndefined();
	});
});

describe("minimumVram", () => {
	it("is the smallest file's need on the GPU at 4096 tokens, mmproj included", () => {
		const needs = memoryNeeds(memory, Q4, 4096);
		expect(minimumVram(memory)).toBeCloseTo((needs?.gpu ?? 0) + (needs?.gpu_or_cpu ?? 0) + 150 * 2 ** 20);
	});
});

describe("memoryFit", () => {
	it("fits on a 24 GB GPU, up to a context it computes", () => {
		const fit = memoryFit(memory, Q4, { vram: 24 * GB, ram: 64 * GB });
		expect(fit?.compatibility).toBe("compatible");
		expect(fit?.expertsInRam).toBeUndefined();
		expect(fit?.maxContextLength).toBeGreaterThan(4096);
		expect(fit?.maxContextLength).toBeLessThan(262_144);
	});

	it("gives less context to less VRAM, and the model's own at most", () => {
		const small = memoryFit(memory, Q4, { vram: 23 * GB })?.maxContextLength ?? 0;
		const large = memoryFit(memory, Q4, { vram: 24 * GB })?.maxContextLength ?? 0;
		expect(small).toBeLessThan(large);
		expect(memoryFit(memory, Q4, { vram: 200 * GB })?.maxContextLength).toBe(262_144);
	});

	it("keeps the experts in RAM on a small GPU", () => {
		expect(memoryFit(memory, Q4, { vram: 8 * GB, ram: 64 * GB })).toMatchObject({
			compatibility: "compatible",
			expertsInRam: true,
		});
	});

	it("is slow when the GPU has no room for a cache of the experts", () => {
		expect(memoryFit(memory, Q4, { vram: 4 * GB })).toMatchObject({
			compatibility: "likely_compatible",
			reason: "small-cache",
		});
	});

	it("doesn't fit when the GPU can't hold what must be on it", () => {
		expect(memoryFit(memory, Q4, { vram: 2 * GB })).toEqual({ compatibility: "incompatible", maxContextLength: 0 });
	});

	it("uses Apple Silicon's GPU share of the unified memory", () => {
		expect(memoryFit(memory, Q4, { ram: 64 * GB, unified: true })?.compatibility).toBe("compatible");
		expect(memoryFit(memory, Q4, { ram: 24 * GB, unified: true })).toMatchObject({
			compatibility: "likely_compatible",
			reason: "gpu-share",
		});
	});
});

describe("speculators, as unsloth ships them", () => {
	/** unsloth/Qwen3.8-Flash-Next-GGUF: trunk-only quants, a root MTP-only GGUF paired by `--spec-type mtp`, more in MTP/ */
	const flashNext: ModelMemory = {
		engine: "llama.cpp",
		engine_version: "b7123",
		context_length: 262_144,
		parts: [
			{ type: "dense", parameters: 3e9, placement: "gpu" },
			{ type: "experts", parameters: 75e9, placement: "gpu_or_cpu", num_experts: 512, num_experts_per_tok: 10 },
			{ type: "mtp", parameters: 1e9, placement: "skipped" },
		],
		kv_cache: { size_per_token: 30_000 },
		compute_buffer: { size: 0.1 * GB, size_per_token: 1000 },
		files: [
			{
				path: "UD-Q4_K_XL/Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf",
				sizes: { dense: 2 * GB, experts: 45 * GB },
				auxiliary: ["mtp-Flash-Next-Q8_0.gguf"],
			},
			{ path: "mtp-Flash-Next-Q8_0.gguf", sizes: { mtp: 1.1 * GB } },
			{ path: "MTP/mtp-Flash-Next-shared-Q4_K_M.gguf", sizes: { mtp: 0.3 * GB } },
		],
	};
	const quant = "UD-Q4_K_XL/Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf";

	it("counts a paired MTP-only file as skipped, without the model's buffers again", () => {
		const needs = memoryNeeds([flashNext], quant, 4096);
		const trunkOnly = memoryNeeds(
			[{ ...flashNext, files: [{ path: quant, sizes: { dense: 2 * GB, experts: 45 * GB } }] }],
			quant,
			4096,
		);
		expect(needs?.skipped).toBe(1.1 * GB);
		expect(needs?.gpu).toBe(trunkOnly?.gpu);
	});

	it("doesn't take a speculator file for the smallest model", () => {
		const needs = memoryNeeds([flashNext], quant, 4096);
		expect(minimumVram([flashNext])).toBeCloseTo((needs?.gpu ?? 0) + (needs?.gpu_or_cpu ?? 0) + 150 * 2 ** 20);
	});

	/** unsloth/gemma-4-E4B-it-GGUF: a separate MTP assistant model and an mmproj with vision and audio encoders */
	const gemma4: ModelMemory[] = [
		{
			engine: "llama.cpp",
			engine_version: "b7123",
			context_length: 131_072,
			parts: [
				{ type: "dense", parameters: 4e9, placement: "gpu" },
				{ type: "ple", parameters: 2.8e9, placement: "disk" },
			],
			kv_cache: { size_per_token: 20_000 },
			files: [
				{
					path: "gemma-4-E4B-it-Q4_K_M.gguf",
					sizes: { dense: 2.5 * GB, ple: 2.8 * GB },
					auxiliary: ["mmproj-F16.gguf", "mtp-gemma-4-E4B-it.gguf"],
				},
			],
		},
		{
			engine: "llama.cpp",
			engine_version: "b7123",
			parts: [{ type: "mtp", parameters: 0.2e9, placement: "skipped" }],
			kv_cache: { size_per_token: 8192 },
			files: [{ path: "mtp-gemma-4-E4B-it.gguf", sizes: { mtp: 0.4 * GB } }],
		},
		{
			engine: "llama.cpp",
			engine_version: "b7123",
			parts: [
				{ type: "vision", parameters: 0.15e9, placement: "gpu" },
				{ type: "audio", parameters: 0.3e9, placement: "gpu" },
			],
			files: [{ path: "mmproj-F16.gguf", sizes: { vision: 0.3 * GB, audio: 0.6 * GB } }],
		},
	];

	it("counts a draft model's own KV cache as skipped, and the mmproj on the GPU", () => {
		const needs = memoryNeeds(gemma4, "gemma-4-E4B-it-Q4_K_M.gguf", 4096);
		expect(needs?.skipped).toBe(0.4 * GB + 8192 * 4096);
		expect(needs?.gpu).toBe(2.5 * GB + 0.9 * GB + 20_000 * 4096);
		expect(needs?.disk).toBe(2.8 * GB);
	});

	it("only counts the model in the minimum VRAM", () => {
		const needs = memoryNeeds(gemma4, "gemma-4-E4B-it-Q4_K_M.gguf", 4096);
		expect(minimumVram(gemma4)).toBeCloseTo((needs?.gpu ?? 0) + (needs?.gpu_or_cpu ?? 0) + 150 * 2 ** 20);
	});
});
