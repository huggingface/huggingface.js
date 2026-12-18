import { HUB_URL } from "../consts";
import type { Dtype, QuantizationConfig } from "./parse-safetensors-metadata";

export interface TransformersQuantizerMetadata {
	/** Bytes per logical quantized weight (e.g. `0.5` for 4-bit, `0.25` for 2-bit BitNet, `1.0` for 8-bit). */
	quantized_element_size?: number;
	/** Canonical quantized weight leaf names declared by the Transformers quantizer. */
	weight_names?: string[];
	/** Canonical auxiliary (scale / zero-point / quant-state) tensor names to exclude from parameter counts. */
	auxiliary_names?: string[];
	/** Checkpoint alias renames (populated once Transformers PR #50245 lands; consumed in Phase 2). */
	checkpoint_renames?: Record<string, string>;
}

export interface TransformersQuantizationMetadata {
	quantizers: Record<string, TransformersQuantizerMetadata>;
}

export interface ResolvedTransformersTensorQuantization {
	/** Canonical quantizer key in `transformers-metadata` (e.g. `"mxfp4"`, `"bitsandbytes_4bit"`, `"bitnet"`). */
	method?: string;
	/** Whether this tensor is quantization bookkeeping (scales, zero-points, quant state) rather than a parameter. */
	isAuxiliary: boolean;
	/** Packing multiplier (`containerBytes / quantized_element_size`), or `1` when unpacked / not applicable. */
	multiplier: number;
}

export const TRANSFORMERS_QUANTIZATION_METADATA_PATH =
	"datasets/huggingface/transformers-metadata/raw/main/quantization.json";

const metadataCache = new Map<string, Promise<TransformersQuantizationMetadata | undefined>>();

function isValidQuantizationMetadata(value: unknown): value is TransformersQuantizationMetadata {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as { quantizers?: unknown }).quantizers === "object" &&
		(value as { quantizers?: unknown }).quantizers !== null
	);
}

/**
 * Fetches `quantization.json` from `huggingface/transformers-metadata`.
 *
 * Results are cached per `hubUrl` in memory when using the default `fetch`, so standalone callers
 * parsing many models only fetch once. Failures return `undefined` (and are not cached) so offline
 * or air-gapped environments degrade gracefully.
 */
export async function fetchTransformersQuantizationMetadata(params?: {
	hubUrl?: string;
	fetch?: typeof fetch;
}): Promise<TransformersQuantizationMetadata | undefined> {
	const hubUrl = params?.hubUrl ?? HUB_URL;
	const useCache = !params?.fetch;

	if (useCache) {
		const cached = metadataCache.get(hubUrl);
		if (cached) {
			return cached;
		}
	}

	const load = (async (): Promise<TransformersQuantizationMetadata | undefined> => {
		try {
			const res = await (params?.fetch ?? fetch)(`${hubUrl}/${TRANSFORMERS_QUANTIZATION_METADATA_PATH}`);
			if (!res.ok) {
				if (useCache) {
					metadataCache.delete(hubUrl);
				}
				return undefined;
			}
			const data: unknown = await res.json();
			if (!isValidQuantizationMetadata(data)) {
				if (useCache) {
					metadataCache.delete(hubUrl);
				}
				return undefined;
			}
			return data;
		} catch {
			if (useCache) {
				metadataCache.delete(hubUrl);
			}
			return undefined;
		}
	})();

	if (useCache) {
		metadataCache.set(hubUrl, load);
	}
	return load;
}

/**
 * Resolves the canonical key in `quantization.json`'s `quantizers` map for a single-method
 * `quantization_config`. Mirrors `transformers`' `AUTO_QUANTIZER_MAPPING` lookup (notably splitting
 * `bitsandbytes` into `bitsandbytes_4bit` / `bitsandbytes_8bit`).
 */
export function resolveTransformersQuantizerKey(quantConfig: QuantizationConfig | undefined): string | undefined {
	if (!quantConfig) {
		return undefined;
	}
	if (quantConfig.load_in_4bit === true) {
		return "bitsandbytes_4bit";
	}
	if (quantConfig.load_in_8bit === true) {
		return "bitsandbytes_8bit";
	}
	return typeof quantConfig.quant_method === "string" ? quantConfig.quant_method.toLowerCase() : undefined;
}

/**
 * Matches a tensor name against a dot-delimited leaf or multi-segment suffix
 * (e.g. `"gate_up_proj_scales"`, `"SCB"`, `"weight.absmax"`, `"weight.quant_state.bitsandbytes__nf4"`).
 */
export function matchesTensorNameSuffix(suffix: string, tensorName: string): boolean {
	return tensorName === suffix || tensorName.endsWith(`.${suffix}`);
}

/**
 * Returns whether `tensorName` is declared as a quantization auxiliary tensor (scale, zero-point,
 * or quant state) by the matching Transformers quantizer in `quantization.json`.
 */
export function isTransformersAuxiliaryTensor(
	tensorName: string,
	quantConfig: QuantizationConfig | undefined,
	metadata?: TransformersQuantizationMetadata,
): boolean {
	if (!metadata) {
		return false;
	}
	const key = resolveTransformersQuantizerKey(quantConfig);
	if (!key) {
		return false;
	}

	const entry = metadata.quantizers[key];
	if (entry?.auxiliary_names?.some((aux) => matchesTensorNameSuffix(aux, tensorName))) {
		return true;
	}

	// Bare `{ quant_method: "bitsandbytes" }` without `load_in_4bit`/`load_in_8bit`: check both bnb variants.
	if (key === "bitsandbytes") {
		for (const variant of ["bitsandbytes_4bit", "bitsandbytes_8bit"]) {
			if (metadata.quantizers[variant]?.auxiliary_names?.some((aux) => matchesTensorNameSuffix(aux, tensorName))) {
				return true;
			}
		}
	}

	return false;
}

/**
 * Returns the packing multiplier from `quantization.json` (`containerBytes / quantized_element_size`),
 * or `undefined` if metadata is unavailable or the quantizer does not declare a static `quantized_element_size`.
 */
export function getTransformersQuantizationMultiplier(
	dtype: Dtype,
	quantConfig: QuantizationConfig | undefined,
	integerContainerBits: Partial<Record<Dtype, number>>,
	metadata?: TransformersQuantizationMetadata,
): number | undefined {
	if (!metadata) {
		return undefined;
	}
	const key = resolveTransformersQuantizerKey(quantConfig);
	if (!key) {
		return undefined;
	}
	const elementSize = metadata.quantizers[key]?.quantized_element_size;
	if (elementSize === undefined || elementSize <= 0) {
		return undefined;
	}
	const containerBits = integerContainerBits[dtype];
	if (!containerBits) {
		return 1;
	}
	const containerBytes = containerBits / 8;
	if (elementSize >= containerBytes) {
		return 1;
	}
	return containerBytes / elementSize;
}

/**
 * Per-tensor resolution entry point backed by `quantization.json`, shared between
 * `parse-safetensors-metadata.ts` and downstream parameter/memory consumers.
 */
export function resolveTransformersTensorQuantization(
	tensorName: string,
	dtype: Dtype,
	quantConfig: QuantizationConfig | undefined,
	integerContainerBits: Partial<Record<Dtype, number>>,
	metadata?: TransformersQuantizationMetadata,
): ResolvedTransformersTensorQuantization {
	const method = resolveTransformersQuantizerKey(quantConfig);
	const isAuxiliary = isTransformersAuxiliaryTensor(tensorName, quantConfig, metadata);
	if (isAuxiliary) {
		return { method, isAuxiliary: true, multiplier: 0 };
	}
	const multiplier = getTransformersQuantizationMultiplier(dtype, quantConfig, integerContainerBits, metadata) ?? 1;
	return { method, isAuxiliary: false, multiplier };
}
