import { HUB_URL } from "../consts";
import type { QuantizationConfig } from "./parse-safetensors-metadata";

export interface TransformersQuantizerMetadata {
	/** Bytes per logical quantized weight (e.g. `0.5` for 4-bit, `0.25` for 2-bit BitNet, `1.0` for 8-bit). */
	quantized_element_size?: number;
	/** Canonical quantized weight leaf names declared by the Transformers quantizer. */
	weight_names?: string[];
	/** Canonical auxiliary (scale / zero-point / quant-state) tensor names to exclude from parameter counts. */
	auxiliary_names?: string[];
}

export interface TransformersQuantizationMetadata {
	quantizers: Record<string, TransformersQuantizerMetadata>;
}

export const TRANSFORMERS_QUANTIZATION_METADATA_PATH =
	"datasets/huggingface/transformers-metadata/raw/main/quantization.json";

const metadataCache = new Map<string, Promise<TransformersQuantizationMetadata>>();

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
 * parsing many models only fetch once. Failures throw a regular `Error` (not `SafetensorParseError`)
 * and are not cached, so callers like the Hub backend preserve the last good parameter count and
 * retry on the next refresh instead of silently writing wrong counts.
 */
export async function fetchTransformersQuantizationMetadata(params?: {
	hubUrl?: string;
	fetch?: typeof fetch;
}): Promise<TransformersQuantizationMetadata> {
	const hubUrl = params?.hubUrl ?? HUB_URL;
	const useCache = !params?.fetch;

	if (useCache) {
		const cached = metadataCache.get(hubUrl);
		if (cached) {
			return cached;
		}
	}

	const url = `${hubUrl}/${TRANSFORMERS_QUANTIZATION_METADATA_PATH}`;
	const load = (async (): Promise<TransformersQuantizationMetadata> => {
		try {
			const res = await (params?.fetch ?? fetch)(url);
			if (!res.ok) {
				throw new Error(`Failed to fetch Transformers quantization metadata from ${url} (HTTP ${res.status}).`);
			}
			const data: unknown = await res.json();
			if (!isValidQuantizationMetadata(data)) {
				throw new Error(`Invalid Transformers quantization metadata payload from ${url}.`);
			}
			return data;
		} catch (err) {
			if (useCache) {
				metadataCache.delete(hubUrl);
			}
			throw err;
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
function resolveTransformersQuantizerKey(quantConfig: QuantizationConfig | undefined): string | undefined {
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
 */
function matchesTensorNameSuffix(suffix: string, tensorName: string): boolean {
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
 * Returns the logical bit width (`quantized_element_size * 8`) declared for `quantConfig` in
 * `quantization.json`, or `undefined` if metadata is unavailable or has no static element size.
 */
export function getTransformersQuantizedBits(
	quantConfig: QuantizationConfig | undefined,
	metadata?: TransformersQuantizationMetadata,
): number | undefined {
	const key = resolveTransformersQuantizerKey(quantConfig);
	const elementSize = key ? metadata?.quantizers[key]?.quantized_element_size : undefined;
	return elementSize !== undefined && elementSize > 0 ? elementSize * 8 : undefined;
}
