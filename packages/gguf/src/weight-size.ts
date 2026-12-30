import { GGML_QUANT_SIZES } from "./quant-descriptions";
import type { GGUFTensorInfo } from "./types";

const BITS_PER_BYTE = 8;

/**
 * Per-layer token embedding table (e.g. gemma3n, hy_v4_flash). llama.cpp only looks up a few of its rows per token, so
 * it lives in RAM or is read on demand from disk, and takes no GPU memory.
 */
export const PER_LAYER_TOKEN_EMBD_TENSOR = "per_layer_token_embd.weight";

export interface GGUFWeightSize {
	/** Bytes of the weights that need fast memory (VRAM or unified memory) */
	fastMemoryBytes: number;
	/** Bytes of the per-layer token embedding table, in RAM or on disk (0 for most models) */
	lookupTableBytes: number;
}

/**
 * Computes the size of the weights from the tensor infos. For a sharded model, pass the tensor infos of all the shards.
 */
export function computeWeightSize(tensorInfos: Pick<GGUFTensorInfo, "name" | "shape" | "dtype">[]): GGUFWeightSize {
	const size: GGUFWeightSize = { fastMemoryBytes: 0, lookupTableBytes: 0 };
	for (const { name, shape, dtype } of tensorInfos) {
		const elementCount = shape.reduce((acc, dim) => acc * Number(dim), 1);
		const bytes = elementCount * (GGML_QUANT_SIZES[dtype] / BITS_PER_BYTE);
		if (name === PER_LAYER_TOKEN_EMBD_TENSOR) {
			size.lookupTableBytes += bytes;
		} else {
			size.fastMemoryBytes += bytes;
		}
	}
	return size;
}
