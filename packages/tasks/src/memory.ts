/**
 * Memory a model needs to run, as reported by the engine that runs it, and whether it fits on given hardware.
 *
 * The values come from the `memory:` list of a model card's metadata, written by the model's authors or by an agent
 * that ran the engine. Field names mirror that YAML (snake_case), since the Hub serves it as is in `cardData`.
 */

/**
 * Where the engine puts a part by default:
 * - gpu: on the GPU
 * - gpu_or_cpu: on the GPU, or in RAM when it doesn't fit (MoE experts with llama.cpp's `--cpu-moe`)
 * - cpu: kept in RAM by the engine (llama.cpp's token embeddings)
 * - disk: read from disk as needed (memory-mapped lookup tables)
 * - skipped: not loaded unless a feature that is off by default is turned on (an MTP head)
 */
export type MemoryPlacement = "gpu" | "gpu_or_cpu" | "cpu" | "disk" | "skipped";

export interface MemoryPart {
	/** What the tensors are: a key of `MEMORY_PART_TYPES`, or a new type, counted in the core model */
	type: string;
	/** Element count, whatever the quantization */
	parameters: number;
	placement: MemoryPlacement;
	/** Routed experts only, as in config.json */
	num_experts?: number;
	num_experts_per_tok?: number;
}

export interface MemoryFile {
	/** Path in the repo: the first shard of a split GGUF, `model.safetensors.index.json`, ... */
	path: string;
	/** Bytes of each part type in this file */
	sizes: Record<string, number>;
	/** The engine's own GPU totals with everything offloaded, at a few context lengths */
	measured?: { context_length: number; vram: number }[];
	/** Paths of the files the engine loads with this one by default, such as the paired mmproj */
	auxiliary?: string[];
}

/** One item of a model card's `memory:` list: what one engine allocates for files sharing one architecture */
export interface ModelMemory {
	/** A `LOCAL_APPS` key or a model library id: "llama.cpp", "transformers", "mlx-lm", ... */
	engine: string;
	engine_version: string;
	context_length?: number;
	/** Every tensor, in groups, the same for every file of the item */
	parts: MemoryPart[];
	kv_cache?: { size_per_token: number; swa_size_per_token?: number; swa_window?: number };
	/** Bytes that don't depend on the context: recurrent state, per-process overhead */
	fixed_size?: number;
	compute_buffer?: { size: number; size_per_token: number };
	files: MemoryFile[];
}

/** Part types, and whether the size given in a model's name counts them */
export const MEMORY_PART_TYPES = {
	dense: { label: "Dense", core: true },
	experts: { label: "Experts", core: true },
	embedding: { label: "Embedding", core: true },
	vision: { label: "Vision", core: true },
	audio: { label: "Audio", core: true },
	/** Lookup tables beside the network */
	ngram: { label: "N-gram embedding", core: false },
	engram: { label: "Engram", core: false },
	ple: { label: "Per-layer embedding", core: false },
	/** Speculative decoding */
	mtp: { label: "MTP", core: false },
	draft: { label: "Draft", core: false },
	dflash: { label: "DFLASH", core: false },
	dspark: { label: "DSPARK", core: false },
	eagle3: { label: "EAGLE3", core: false },
} satisfies Record<string, { label: string; core: boolean }>;

export type MemoryPartType = keyof typeof MEMORY_PART_TYPES;

function isCore(type: string): boolean {
	return Object.hasOwn(MEMORY_PART_TYPES, type) ? MEMORY_PART_TYPES[type as MemoryPartType].core : true;
}

export interface ParameterBreakdown {
	total: number;
	/** The parameters a model's name counts: the "35B" of Qwen4-35B-A3B */
	core: number;
	byType: Record<string, number>;
	moe?: { numExperts: number; numExpertsPerTok: number; active: number };
}

export function parameterBreakdown(item: ModelMemory): ParameterBreakdown {
	const byType: Record<string, number> = {};
	let total = 0;
	let core = 0;
	let active = 0;
	let moe: ParameterBreakdown["moe"];
	for (const part of item.parts) {
		total += part.parameters;
		byType[part.type] = (byType[part.type] ?? 0) + part.parameters;
		if (!isCore(part.type)) {
			continue;
		}
		core += part.parameters;
		if (part.num_experts && part.num_experts_per_tok) {
			active += (part.parameters * part.num_experts_per_tok) / part.num_experts;
			moe ??= { numExperts: part.num_experts, numExpertsPerTok: part.num_experts_per_tok, active: 0 };
		} else {
			active += part.parameters;
		}
	}
	if (moe) {
		moe.active = active;
	}
	return { total, core, byType, moe };
}

/** Bytes per placement. The context-dependent buffers (KV cache, state, compute) are in `gpu` */
export type MemoryNeeds = Record<MemoryPlacement, number>;

const MIN_CONTEXT = 4096;
const UBATCH = 512;
const MiB = 2 ** 20;
/** Constant per-process overhead seen in nvidia-smi on top of llama.cpp's buffers (147 to 154 MiB) */
const CUDA_CONTEXT = 150 * MiB;
/** The MoE cache needs about 10% of the experts for a ~75% decode hit rate */
const MOE_CACHE_SHARE = 0.1;
/** Above this, llama.cpp reads mmap'd experts from disk */
const RAM_OVERCOMMIT = 1.2;
/** Share of the unified memory the GPU can use on Apple Silicon (`recommendedMaxWorkingSetSize`), approximately */
const APPLE_GPU_SHARE = 0.75;

const pad256 = (n: number) => Math.ceil(n / 256) * 256;

function findFile(memory: ModelMemory[], path: string): { item: ModelMemory; file: MemoryFile } | undefined {
	for (const item of memory) {
		const file = item.files.find((f) => f.path === path);
		if (file) {
			return { item, file };
		}
	}
	return undefined;
}

/** Whether the engine loads some of the file by default, unlike a speculator it only loads when asked */
function loadsByDefault(item: ModelMemory, file: MemoryFile): boolean {
	const placements = new Map(item.parts.map((part) => [part.type, part.placement]));
	return Object.keys(file.sizes).some((type) => (placements.get(type) ?? "gpu") !== "skipped");
}

function fileNeeds(item: ModelMemory, file: MemoryFile, contextLength: number): MemoryNeeds {
	const needs: MemoryNeeds = { gpu: 0, gpu_or_cpu: 0, cpu: 0, disk: 0, skipped: 0 };
	const placements = new Map(item.parts.map((part) => [part.type, part.placement]));
	for (const [type, size] of Object.entries(file.sizes)) {
		needs[placements.get(type) ?? "gpu"] += size;
	}

	const cells = pad256(contextLength);
	const kv = item.kv_cache;
	const perToken = (kv?.size_per_token ?? 0) + (item.compute_buffer?.size_per_token ?? 0);
	const modeled =
		(kv?.size_per_token ?? 0) * cells +
		(kv?.swa_size_per_token ?? 0) * Math.min(cells, pad256((kv?.swa_window ?? 0) + UBATCH)) +
		(item.fixed_size ?? 0) +
		(item.compute_buffer?.size ?? 0) +
		(item.compute_buffer?.size_per_token ?? 0) * contextLength;
	const points = [...(file.measured ?? [])].sort((a, b) => a.context_length - b.context_length);
	/// The engine's totals include the weights it offloads, and catch what doesn't grow in a straight line
	const context = points.length ? interpolate(points, contextLength, perToken) - needs.gpu - needs.gpu_or_cpu : modeled;
	if (loadsByDefault(item, file)) {
		needs.gpu += Math.max(0, context);
	} else if (!item.parts.some((part) => part.placement !== "skipped")) {
		/// A draft model of its own architecture (Gemma 4's MTP assistant, a DSpark model) has its own KV cache
		needs.skipped += Math.max(0, context);
	}
	/// else a head split out of the model (an MTP-only GGUF) shares the model's buffers
	return needs;
}

/** Linear between the nearest measurements, extended with the nearest segment (or `slope` for a single one) */
function interpolate(points: { context_length: number; vram: number }[], x: number, slope: number): number {
	if (points.length === 1) {
		return points[0].vram + slope * (x - points[0].context_length);
	}
	const after = points.findIndex((p) => p.context_length >= x);
	const i = after === -1 ? points.length - 1 : Math.max(after, 1);
	const a = points[i - 1];
	const b = points[i];
	return a.vram + ((b.vram - a.vram) * (x - a.context_length)) / (b.context_length - a.context_length);
}

/** Bytes per placement that `path` needs at `contextLength` tokens, with the files the engine loads with it */
export function memoryNeeds(memory: ModelMemory[], path: string, contextLength: number): MemoryNeeds | undefined {
	const found = findFile(memory, path);
	if (!found) {
		return undefined;
	}
	const needs = fileNeeds(found.item, found.file, contextLength);
	for (const auxiliaryPath of found.file.auxiliary ?? []) {
		const auxiliary = findFile(memory, auxiliaryPath);
		if (auxiliary) {
			const extra = fileNeeds(auxiliary.item, auxiliary.file, contextLength);
			for (const placement of Object.keys(needs) as MemoryPlacement[]) {
				needs[placement] += extra[placement];
			}
		}
	}
	return needs;
}

/**
 * GPU bytes the smallest model file needs with everything offloaded at 4096 tokens, llama.cpp's smallest default
 * context. Files loaded with another one, projectors and speculators don't count on their own: none of them runs alone.
 */
export function minimumVram(memory: ModelMemory[]): number | undefined {
	const auxiliary = new Set(memory.flatMap((item) => item.files.flatMap((file) => file.auxiliary ?? [])));
	let minimum: number | undefined;
	for (const item of memory) {
		if (item.parts.every((part) => part.type === "vision" || part.type === "audio")) {
			continue;
		}
		for (const file of item.files) {
			if (auxiliary.has(file.path) || !loadsByDefault(item, file)) {
				continue;
			}
			const needs = memoryNeeds(memory, file.path, MIN_CONTEXT);
			if (needs) {
				const vram = needs.gpu + needs.gpu_or_cpu + CUDA_CONTEXT;
				minimum = minimum === undefined ? vram : Math.min(minimum, vram);
			}
		}
	}
	return minimum;
}

export interface MemoryHardware {
	/** Total VRAM of the GPUs in bytes, undefined without a GPU */
	vram?: number;
	/** System RAM in bytes, undefined if unknown */
	ram?: number;
	/** Apple Silicon: one memory pool for the CPU and the GPU */
	unified?: boolean;
}

/** The levels of the Hub's hardware compatibility widget */
export type MemoryCompatibility = "compatible" | "likely_compatible" | "incompatible";

export interface MemoryFit {
	compatibility: MemoryCompatibility;
	/** Compatible with the MoE experts in RAM and a cache of them on the GPU */
	expertsInRam?: boolean;
	/**
	 * Why it is only likely compatible, as it would run slowly:
	 * - small-cache: the GPU has room for a cache of less than 10% of the MoE experts
	 * - disk: part of the MoE experts are read from disk
	 * - cpu-offload: some layers run on the CPU
	 * - gpu-share: over the share of the unified memory Apple Silicon's GPU can use
	 */
	reason?: "small-cache" | "disk" | "cpu-offload" | "gpu-share";
	/** The largest context length that keeps this level, at most the model's (0 when incompatible) */
	maxContextLength: number;
}

type Verdict = Omit<MemoryFit, "maxContextLength">;

const rank = (verdict: Verdict) =>
	verdict.compatibility === "compatible"
		? verdict.expertsInRam
			? 1
			: 0
		: verdict.compatibility === "likely_compatible"
			? 2
			: 3;

/** Share of the experts that don't fit in the RAM next to `other` bytes */
function expertsOnDisk(experts: number, other: number, ram: number): number {
	return experts ? Math.max(0, experts - (ram / RAM_OVERCOMMIT - other)) / experts : 1;
}

function judge(needs: MemoryNeeds, hardware: MemoryHardware): Verdict {
	const { gpu, gpu_or_cpu: experts, cpu } = needs;
	const { vram, ram } = hardware;

	/// RAM only (Apple Silicon's GPU memory is part of it): no CUDA context, experts beyond the RAM come from disk
	if (hardware.unified || vram === undefined) {
		const memory = ram ?? 0;
		const total = gpu + experts + cpu;
		if (total <= (hardware.unified ? memory * APPLE_GPU_SHARE : memory)) {
			return { compatibility: "compatible" };
		}
		if (total <= memory) {
			return { compatibility: "likely_compatible", reason: "gpu-share" };
		}
		return expertsOnDisk(experts, total - experts, memory) <= 0.5
			? { compatibility: "likely_compatible", reason: "disk" }
			: { compatibility: "incompatible" };
	}

	const core = gpu + CUDA_CONTEXT;
	if (core + experts <= vram) {
		return { compatibility: "compatible" };
	}
	if (core > vram || !experts) {
		/// layers offloaded to the CPU: needs the RAM to be known
		return ram !== undefined && core + experts + cpu <= vram + ram
			? { compatibility: "likely_compatible", reason: "cpu-offload" }
			: { compatibility: "incompatible" };
	}
	const onDisk = ram === undefined ? 0 : expertsOnDisk(experts, cpu, ram);
	if (onDisk > 0.5) {
		return { compatibility: "incompatible" };
	}
	if (onDisk > 0) {
		return { compatibility: "likely_compatible", reason: "disk" };
	}
	if (vram - core < experts * MOE_CACHE_SHARE) {
		return { compatibility: "likely_compatible", reason: "small-cache" };
	}
	return { compatibility: "compatible", expertsInRam: true };
}

/**
 * Whether `path` runs on `hardware`, and the largest context length it can use there. The level is the best one
 * reached at 4096 tokens, like llama.cpp, which shrinks the context down to 4096 before it offloads anything.
 */
export function memoryFit(memory: ModelMemory[], path: string, hardware: MemoryHardware): MemoryFit | undefined {
	const found = findFile(memory, path);
	if (!found) {
		return undefined;
	}
	/// `memoryNeeds` finds the file, as `findFile` just did
	const verdictAt = (contextLength: number) => judge(memoryNeeds(memory, path, contextLength) as MemoryNeeds, hardware);
	const verdict = verdictAt(MIN_CONTEXT);
	if (verdict.compatibility === "incompatible") {
		return { ...verdict, maxContextLength: 0 };
	}

	const keeps = (contextLength: number) => rank(verdictAt(contextLength)) <= rank(verdict);
	const max = Math.max(MIN_CONTEXT, found.item.context_length ?? MIN_CONTEXT);
	if (keeps(max)) {
		return { ...verdict, maxContextLength: max };
	}
	/// In blocks of 256 tokens, the KV cache's cell padding: `good` keeps the level, `bad` doesn't
	let good = MIN_CONTEXT / 256;
	let bad = Math.ceil(max / 256);
	while (bad - good > 1) {
		const mid = Math.floor((good + bad) / 2);
		if (keeps(mid * 256)) {
			good = mid;
		} else {
			bad = mid;
		}
	}
	return { ...verdict, maxContextLength: good * 256 };
}
