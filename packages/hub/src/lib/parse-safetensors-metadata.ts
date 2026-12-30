import type { CredentialsParams, RepoDesignation } from "../types/public";
import { omit } from "../utils/omit";
import { toRepoId } from "../utils/toRepoId";
import { typedEntries } from "../utils/typedEntries";
import { downloadFile } from "./download-file";
import { fileExists } from "./file-exists";
import { promisesQueue } from "../utils/promisesQueue";
import type { SetRequired } from "../vendor/type-fest/set-required";
import { MAX_WEIGHT_MAP_ENTRIES, parseSafetensorsIndexStream } from "./parse-safetensors-index";
import { HUB_URL } from "../consts";
import { checkCredentials } from "../utils/checkCredentials";
import { sum } from "../utils/sum";
import { chunk } from "../utils/chunk";
import { XetBlob } from "../utils/XetBlob";
import { pathsInfo } from "./paths-info";
import { computeMoeInfo } from "./safetensors-moe-analysis";
import type { MoeConfigFields, MoeInfo, MoeModelConfig } from "./safetensors-moe-analysis";

export type { MoeInfo } from "./safetensors-moe-analysis";

export const SAFETENSORS_FILE = "model.safetensors";
export const SAFETENSORS_INDEX_FILE = "model.safetensors.index.json";
/// Safetensors filenames and weight subfolders used by the `diffusers` library
/// (see LIBRARY_WEIGHT_CANDIDATES below).
export const DIFFUSERS_SAFETENSORS_FILE = "diffusion_pytorch_model.safetensors";
export const DIFFUSERS_SAFETENSORS_INDEX_FILE = "diffusion_pytorch_model.safetensors.index.json";
export const DIFFUSERS_WEIGHTS_SUBFOLDERS = ["transformer", "unet"] as const;
/// We advise model/library authors to use the filenames above for convention inside model repos,
/// but in some situations safetensors weights have different filenames.
export const RE_SAFETENSORS_FILE = /\.safetensors$/;
export const RE_SAFETENSORS_INDEX_FILE = /\.safetensors\.index\.json$/;
export const RE_SAFETENSORS_SHARD_FILE =
	/^(?<prefix>(?<basePrefix>.*?)[_-])(?<shard>\d{5,6})-of-(?<total>\d{5,6})\.safetensors$/;
export interface SafetensorsShardFileInfo {
	prefix: string;
	basePrefix: string;
	shard: string;
	total: string;
}
export function parseSafetensorsShardFilename(filename: string): SafetensorsShardFileInfo | null {
	const match = RE_SAFETENSORS_SHARD_FILE.exec(filename);
	if (match && match.groups) {
		return {
			prefix: match.groups["prefix"],
			basePrefix: match.groups["basePrefix"],
			shard: match.groups["shard"],
			total: match.groups["total"],
		};
	}
	return null;
}

const PARALLEL_DOWNLOADS = 20;
const PATHS_INFO_BATCH_SIZE = 1_000;
/// Covers the header of almost all shards (typically a few KB to ~100KB), larger ones need a second read
const HEADER_SPECULATIVE_READ_LENGTH = 100_000;
const MAX_HEADER_LENGTH = 25_000_000; // 25MB
const MAX_CONFIG_LENGTH = 10_000_000; // 10MB — config.json is typically small; cap to avoid large memory use
const MAX_SHARD_COUNT = 10_000; // well above any real sharded model; blocks crafted index with millions of entries
// Upper bound on a single tensor dimension, mirroring the gguf package. Dims are multiplied
// together for the parameter count, and were trusted unchecked. Absurdly generous — the
// largest dimension in a real model is a vocab size, O(10^5).
const MAX_TENSOR_DIM = 2 ** 32;
const GPTQ_QWEIGHT_SUFFIX = "qweight";
const GPTQ_AWQ_AUXILIARY_SUFFIXES = ["qzeros", "g_idx", "scales"];
const MLX_QUANTIZATION_METHOD = "mlx";
const MLX_QUANTIZATION_MODES: ReadonlySet<string> = new Set(["affine", "mxfp4", "nvfp4", "mxfp8"]);
const MLX_AFFINE_BITS: ReadonlySet<number> = new Set([2, 3, 4, 5, 6, 8]);
const MLX_AFFINE_GROUP_SIZES: ReadonlySet<number> = new Set([32, 64, 128]);

/**
 * Block/group scales and zero-points stored alongside quantized weights. They are quantization
 * bookkeeping, not model parameters, so counting them inflates the total — for a fine-grained
 * scheme there is one scale per 32 weights, which is a percent-level error on its own and masks
 * the much larger undercount from unpacked sub-byte weights.
 */
const QUANTIZATION_AUXILIARY_SUFFIXES = [
	// NB: a bare `.scale` / `.scales` is deliberately absent — some architectures have *learnable*
	// scale parameters under that name, and dropping those would undercount. The block scales that
	// do use it (e.g. DeepSeek-V4's `attn.wkv.scale`) are caught by SCALE_ONLY_DTYPES instead,
	// and GPTQ/AWQ `scales` is already handled by the gptq/awq branch below.
	"weight_scale",
	"weight_scale_inv",
	"weight_scale_2",
	"weight_global_scale",
	"weight_zero_point",
	"input_scale",
	"input_global_scale",
	"input_zero_point",
	"zero_point",
	// compressed-tensors records each packed tensor's logical shape alongside it; it's a 2-element
	// I32 tensor, so it was not only counted but multiplied by the packing factor.
	"weight_shape",
	// Activation-ordering permutation indices, emitted by the pack-quantized compressor whenever
	// `actorder: "group"`. One I32 index per input column, so — like `weight_shape` — it was both
	// counted and scaled by the packing factor.
	"weight_g_idx",
];

interface AuxiliaryTensorRule {
	/** Match the full tensor name, including the leading dot or underscore. */
	suffixes: readonly string[];
	dtype?: Dtype;
	routedExpertOnly?: boolean;
}

// Fused expert scales share the tensor's name, e.g. experts.w1_weight_scale.
const FUSED_SCALES: AuxiliaryTensorRule = { suffixes: ["_weight_scale", "_weight_scale_2", "_input_scale"] };
const MODELOPT_AUXILIARIES: AuxiliaryTensorRule[] = [
	FUSED_SCALES,
	{
		dtype: "F32",
		suffixes: [".k_proj.k_scale", ".v_proj.v_scale", "_weight_amax", "_weight_outer_scale_denominator"],
	},
];

const AUXILIARIES_BY_METHOD = new Map<string, readonly AuxiliaryTensorRule[]>([
	["modelopt", MODELOPT_AUXILIARIES],
	["modelopt_mixed", MODELOPT_AUXILIARIES],
	["fp8", [FUSED_SCALES]],
	// Preserve learnable scales stored in other dtypes.
	["mxfp4", [{ dtype: "U8", suffixes: ["_scales", "_scale"] }]],
	["nvfp4", [{ dtype: "U8", suffixes: [".scales_swizzled"] }]],
	["compressed-tensors", [{ routedExpertOnly: true, suffixes: [".gate_up_proj_scale", ".down_proj_scale"] }]],
]);

/**
 * bitsandbytes keeps its double-quantization state beside each 4-bit weight: `absmax` (one value
 * per 64-weight block), the nested quantization of those absmax values, and the NF4/FP4 lookup
 * table. All bookkeeping — and because they share the weight's U8 container they were also
 * multiplied by the 4-bit packing factor, the same double error `weight_shape` had.
 */
const BITSANDBYTES_AUXILIARY_SUFFIXES = ["absmax", "quant_map", "nested_absmax", "nested_quant_map"];

/** Serialized quant state, e.g. `weight.quant_state.bitsandbytes__nf4` / `...__fp4`. */
const BITSANDBYTES_QUANT_STATE_PREFIX = "bitsandbytes__";

/**
 * Exponent-only float formats. These exist solely to hold MX-style block scales (`scale_fmt`
 * `ue8m0` and friends), never weights, so they're never parameters regardless of tensor name.
 */
const SCALE_ONLY_DTYPES: ReadonlySet<string> = new Set(["F8_E8M0", "E8M0", "UE8"]);

/**
 * Width, in bits, of the integer container a sub-byte quantized weight is packed into.
 *
 * The packing factor is `containerBits / num_bits`, so this must follow the *storage* dtype:
 * GPTQ/AWQ pack 4-bit weights 8-per-`I32`, while MXFP4-style schemes pack them 2-per-`U8`/`I8`.
 * Assuming a 32-bit container for everything undercounts the latter by 4x.
 */
const INTEGER_CONTAINER_BITS: Partial<Record<Dtype, number>> = {
	U8: 8,
	I8: 8,
	U16: 16,
	I16: 16,
	U32: 32,
	I32: 32,
};

/**
 * Sub-byte weight formats that may appear in `expert_dtype` / a compressed-tensors format string.
 *
 * NB: no `fp6` entry — MXFP6 weights are stored in the native `F6_E2M3` / `F6_E3M2` safetensors
 * dtypes rather than packed into an integer container, so a 6-bit width here could only ever
 * produce a wrong multiplier.
 */
const SUB_BYTE_FORMAT_BITS: Array<[pattern: string, bits: number]> = [
	["nvfp4", 4],
	["mxfp4", 4],
	["fp4", 4],
	["int4", 4],
	["uint4", 4],
	["nf4", 4],
	["int2", 2],
];

/**
 * Whether a tensor belongs to a *routed* expert, which is what `expert_dtype` describes.
 *
 * MoEs place them under an `experts` container — `…ffn.experts.0.w1.weight`,
 * `…block_sparse_moe.experts.3.w2.weight_packed`. `shared_experts` are always-on dense layers
 * quantized like the rest of the model, so they're excluded.
 */
function isRoutedExpertTensor(tensorName: string): boolean {
	return tensorName.includes(".experts.") && !tensorName.includes("shared_experts");
}

/** Codec tensors that require a dedicated decoder rather than a scalar packing ratio. */
const UNDECODABLE_PACKED_RE = /\.(?:streams|trellis|tq_words)$/;
/** Suffixes that explicitly denote packed/quantized integer containers (never 1-per-byte unpacked weights). */
const PACKED_WEIGHT_SUFFIX_RE = /(?:^|[._])(?:qweight|q|packed|blocks)$/;
/** Unpacked weight names that still need a known quantization rule when stored in an integer dtype. */
const WEIGHT_SUFFIX_RE = /(?:^|[._])(?:weight|gate_up_proj|down_proj|w[123]|w13)$/;
/** Explicit 8-bit integer format/algorithm names (1 value per byte when unpacked). */
const INT8_FORMAT_RE = /^u?int8(?:_|$)/i;
/** Native floating-point format names (stored in float dtypes, never integer containers). */
const NATIVE_FLOAT_FORMAT_RE = /^(?:f|fp|bf|bfloat|float)(?:8|16|32|64)(?:_|$)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueValue<T>(values: Iterable<T>): T | undefined {
	let first: T | undefined;
	let seen = false;
	for (const value of values) {
		if (!seen) {
			first = value;
			seen = true;
		} else if (value !== first) {
			return undefined;
		}
	}
	return first;
}

/** Reads a bit width out of a free-form format/dtype string, e.g. `"mxfp4-pack-quantized"` -> 4. */
function bitsFromFormatString(format: string | null | undefined): number | undefined {
	if (typeof format !== "string") {
		return undefined;
	}
	const normalized = format.toLowerCase();
	return SUB_BYTE_FORMAT_BITS.find(([pattern]) => normalized.includes(pattern))?.[1];
}

function multiplierFromFormatString(dtype: Dtype, format: unknown, isUnpackedByte: boolean): number | undefined {
	if (typeof format !== "string") {
		return undefined;
	}
	if (isUnpackedByte && INT8_FORMAT_RE.test(format)) {
		return 1;
	}
	return packingFactor(dtype, bitsFromFormatString(format));
}

/**
 * Algorithm of a ModelOpt-quantized weight: the most specific `quantized_layers` entry (mixed
 * precision) for the module or one of its parents, then the global `quant_algo`. ModelOpt lists
 * fused containers such as `model.layers.0.mlp.experts`, which cover every `…experts.N.down_proj`
 * below them.
 *
 * A module-level declaration wins even when it isn't sub-byte: in a mixed FP8 + NVFP4 export the
 * FP8 layers must not inherit the 4-bit width of the global algorithm.
 */
function getModelOptAlgorithm(tensorName: string, quantConfig: QuantizationConfig): string | undefined {
	const layers = quantConfig.quantized_layers;
	if (isRecord(layers)) {
		let target = getTensorModuleName(tensorName);
		while (true) {
			if (Object.prototype.hasOwnProperty.call(layers, target)) {
				return layers[target]?.quant_algo;
			}
			const parentIndex = target.lastIndexOf(".");
			if (parentIndex === -1) {
				break;
			}
			target = target.slice(0, parentIndex);
		}
	}

	return quantConfig.quant_algo;
}

/**
 * Packing factor for a known width in an integer container.
 *
 * The packing is dense across elements: the reference compressor stores
 * `ceil(cols * num_bits / containerBits)` containers per row, so a container holds exactly
 * `containerBits / num_bits` values — deliberately *not* floored, because that ratio isn't a whole
 * number for widths which don't divide the container. Flooring 3-bit-in-`I32` to 10 values instead
 * of 10.67 undercounts by 6%.
 *
 * Because of that `ceil`, the final column may be partly padding, so the result is an upper bound —
 * off by at most `containerBits / num_bits - 1` values per row.
 */
function packingFactor(dtype: Dtype, numBits: number | undefined): number | undefined {
	const containerBits = INTEGER_CONTAINER_BITS[dtype];
	if (!containerBits || !numBits || !Number.isInteger(numBits) || numBits <= 0 || numBits > containerBits) {
		return undefined;
	}
	return containerBits / numBits;
}

/**
 * Thrown when a safetensors file or sharded index is malformed (bad header, invalid tensor
 * entry, unsafe shard filename, …) rather than a failure when fetching, so callers can treat
 * the failure as permanent — e.g. drop a cached parse result instead of keeping it for retry.
 */
export class SafetensorParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SafetensorParseError";
	}
}

/**
 * Validates one tensor entry from a header: dims are finite integers under `MAX_TENSOR_DIM`,
 * `data_offsets` are sane, and — when the file size is known — the declared byte span fits in
 * the file. `data_offsets` is checked rather than `shape * dtype size` because the two may
 * legitimately disagree (padding), so offsets are the only ground truth the format gives us.
 */
export function validateTensorEntry(
	path: string,
	tensorName: string,
	info: TensorInfo,
	fileSizeBytes: number | undefined,
): void {
	if (!Array.isArray(info.shape) || !Array.isArray(info.data_offsets) || info.data_offsets.length !== 2) {
		throw new SafetensorParseError(`Failed to parse file ${path}: tensor "${tensorName}" is malformed.`);
	}
	for (const dim of info.shape) {
		if (!Number.isFinite(dim) || !Number.isInteger(dim) || dim < 0) {
			throw new SafetensorParseError(
				`Failed to parse file ${path}: tensor "${tensorName}" has an invalid dimension (${dim}).`,
			);
		}
		if (dim > MAX_TENSOR_DIM) {
			throw new SafetensorParseError(
				`Failed to parse file ${path}: tensor "${tensorName}" dimension is ${dim}, which exceeds the maximum allowed (${MAX_TENSOR_DIM}).`,
			);
		}
	}
	const [begin, end] = info.data_offsets;
	if (
		!Number.isFinite(begin) ||
		!Number.isFinite(end) ||
		!Number.isInteger(begin) ||
		!Number.isInteger(end) ||
		begin < 0 ||
		end < begin
	) {
		throw new SafetensorParseError(`Failed to parse file ${path}: tensor "${tensorName}" has invalid data_offsets.`);
	}
	// Skipped when the size is unknown (e.g. a custom fetch whose returned blob doesn't report
	// it) rather than blocking the parse on a guess.
	if (fileSizeBytes !== undefined && end > fileSizeBytes) {
		throw new SafetensorParseError(
			`Failed to parse file ${path}: tensor "${tensorName}" declares data_offsets ending at ${end}, ` +
				`which exceeds the file size (${fileSizeBytes} bytes). The file is malformed.`,
		);
	}
}

type FileName = string;

export type TensorName = string;
export type Dtype =
	| "F64"
	| "F32"
	| "C64"
	| "F16"
	| "F8_E4M3"
	| "F8_E4M3FNUZ"
	| "F8_E5M2"
	| "F8_E5M2FNUZ"
	| "F8_E8M0"
	| "E8M0"
	| "F6_E3M2"
	| "F6_E2M3"
	| "F4"
	| "FP4"
	| "BF16"
	| "I64"
	| "U64"
	| "I32"
	| "U32"
	| "I16"
	| "I8"
	| "U16"
	| "U8"
	| "UE8"
	| "BOOL";

export interface TensorInfo {
	dtype: Dtype;
	shape: number[];
	data_offsets: [number, number];
}

export type SafetensorsFileHeader = Record<TensorName, TensorInfo> & {
	__metadata__?: { total_parameters?: string | number } & Record<string, string>;
};

export interface SafetensorsIndexJson {
	dtype?: string;
	/// ^there's sometimes a dtype but it looks inconsistent.
	metadata?: { total_parameters?: string | number } & Record<string, string>;
	/// ^ why the naming inconsistency?
	/**
	 * Mapping of tensor name -> shard filename.
	 *
	 * Omitted when the index holds more than `MAX_WEIGHT_MAP_ENTRIES` tensors: such indexes are
	 * consumed in streaming mode and the map is never materialized, so that memory stays bounded
	 * (see `parse-safetensors-index.ts`). Every model below that threshold — i.e. all of them bar a
	 * couple of huge MoEs, which previously failed to parse outright — is unaffected.
	 *
	 * If you only need the shard list, use `filepaths` on the parse result instead.
	 */
	weight_map?: Record<TensorName, FileName>;
}

export type SafetensorsShardedHeaders = Record<FileName, SafetensorsFileHeader>;

/**
 * Parameters of the parts stored beside the main network, included in `parameterCount`.
 * Reported only when `config.json` declares a part and the weights match it.
 */
export interface SafetensorsParameterCountByComponent {
	/** n-gram embedding tables (Qwen, LongCat) */
	ngram?: number;
	/** Engram embedding tables (DeepSeek, Tencent Hy) */
	engram?: number;
	/** Multi-token prediction head */
	mtp?: number;
	/** DSpark draft model */
	dspark?: number;
	/** DFly draft model (Tencent Hy) */
	dfly?: number;
}

export type SafetensorsParseFromRepo =
	| {
			sharded: false;
			header: SafetensorsFileHeader;
			parameterCount?: Partial<Record<Dtype, number>>;
			/** Packed weights could not be decoded reliably. Avoid displaying totals when set. */
			parameterCountUnreliable?: true;
			parameterTotal?: number;
			parameterCountByComponent?: SafetensorsParameterCountByComponent;
			/** MoE active parameters, omitted when the split cannot be established */
			moe?: MoeInfo;
			filepaths: string[];
	  }
	| {
			sharded: true;
			index: SafetensorsIndexJson;
			headers: SafetensorsShardedHeaders;
			parameterCount?: Partial<Record<Dtype, number>>;
			/** Packed weights could not be decoded reliably. Avoid displaying totals when set. */
			parameterCountUnreliable?: true;
			parameterTotal?: number;
			parameterCountByComponent?: SafetensorsParameterCountByComponent;
			/** MoE active parameters, omitted when the split cannot be established */
			moe?: MoeInfo;
			filepaths: string[];
	  };

/**
 * Fetches and parses model config.json
 */
async function fetchModelConfig(
	params: {
		repo: RepoDesignation;
		revision?: string;
		hubUrl?: string;
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<ModelConfig | null> {
	try {
		const configBlob = await downloadFile({
			...params,
			path: "config.json",
		});

		if (!configBlob) {
			return null;
		}

		const config = JSON.parse(await configBlob.slice(0, MAX_CONFIG_LENGTH).text());
		return config as ModelConfig;
	} catch (error) {
		// Config file might not exist or be inaccessible
		return null;
	}
}

async function parseSingleFile(
	path: string,
	params: {
		repo: RepoDesignation;
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<SafetensorsFileHeader> {
	return parseHeaderFromBlob(path, await downloadFile({ ...params, path }));
}

async function parseHeaderFromBlob(path: string, blob: Blob | null): Promise<SafetensorsFileHeader> {
	if (!blob) {
		throw new SafetensorParseError(`Failed to parse file ${path}: failed to fetch safetensors header length.`);
	}

	// Read the length and (usually) the whole header in a single request
	const prefix = new Uint8Array(await blob.slice(0, HEADER_SPECULATIVE_READ_LENGTH).arrayBuffer());
	if (prefix.byteLength < 8) {
		throw new SafetensorParseError(
			`Failed to parse file ${path}: file is ${prefix.byteLength} bytes, too short for a safetensors header.`,
		);
	}
	const lengthOfHeader = new DataView(prefix.buffer).getBigUint64(0, true);
	// ^little-endian
	if (lengthOfHeader <= 0) {
		throw new SafetensorParseError(`Failed to parse file ${path}: safetensors header is malformed.`);
	}
	if (lengthOfHeader > MAX_HEADER_LENGTH) {
		throw new SafetensorParseError(
			`Failed to parse file ${path}: safetensor header is too big. Maximum supported size is ${MAX_HEADER_LENGTH} bytes.`,
		);
	}

	const headerEnd = 8 + Number(lengthOfHeader);
	let headerBytes = prefix.subarray(8, headerEnd);
	if (headerEnd > prefix.byteLength) {
		if (headerEnd > blob.size) {
			throw new SafetensorParseError(`Failed to parse file ${path}: safetensors header is malformed.`);
		}
		headerBytes = new Uint8Array(headerEnd - 8);
		headerBytes.set(prefix.subarray(8));
		headerBytes.set(
			new Uint8Array(await blob.slice(prefix.byteLength, headerEnd).arrayBuffer()),
			prefix.byteLength - 8,
		);
	}

	let header: SafetensorsFileHeader;
	try {
		header = JSON.parse(new TextDecoder().decode(headerBytes));
	} catch (err) {
		throw new SafetensorParseError(`Failed to parse file ${path}: safetensors header is not valid JSON.`);
	}

	// The blob's size is the file's true size (WebBlob learns it from the Content-Range probe);
	// undefined when a custom fetch doesn't report one.
	const fileSizeBytes = Number.isFinite(blob.size) && blob.size >= 0 ? blob.size : undefined;

	for (const [tensorName, info] of typedEntries(omit(header, "__metadata__"))) {
		validateTensorEntry(path, tensorName, info, fileSizeBytes);
	}

	return header;
}

async function parseShardedIndex(
	path: string,
	params: {
		repo: RepoDesignation;
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<{ index: SafetensorsIndexJson; shardFilenames: string[] }> {
	const indexBlob = await downloadFile({
		...params,
		path,
	});

	if (!indexBlob) {
		throw new SafetensorParseError(`Failed to parse file ${path}: failed to fetch safetensors index.`);
	}

	try {
		// Parsed as a stream rather than with JSON.parse: index files for large MoEs reach tens of MB
		// (Kimi-K3: ~60MB / 497k tensors) and used to be truncated to MAX_HEADER_LENGTH and fail. We
		// only need `metadata` plus the distinct shard filenames, so memory stays proportional to the
		// shard count instead of the tensor count.
		const { dtype, metadata, shardFilenames, weightMap } = await parseSafetensorsIndexStream(indexBlob.stream(), {
			maxShardCount: MAX_SHARD_COUNT,
		});
		return {
			index: { dtype, metadata, weight_map: weightMap },
			shardFilenames,
		};
	} catch (error) {
		throw new SafetensorParseError(
			`Failed to parse file ${path}: ${error instanceof Error ? error.message : "not a valid JSON."}`,
		);
	}
}

/**
 * `weight_map` filenames come from a repo file, so they're attacker-controlled: they must stay
 * relative paths inside the index's own directory.
 *
 * A literal `includes("..")` check isn't enough, because the URL the filename ends up in is parsed
 * by the WHATWG URL parser *after* the check, and that parser percent-decodes dot segments:
 * `%2e%2e` (or `.%2e`, `%2E%2E`, …) is a `..` segment for it, so it escapes the repo — and with a
 * credential attached, the request lands authorized on another repo's `resolve` URL.
 *
 * So decode before validating (repeatedly, to catch `%252e%252e`), and reject anything that isn't a
 * plain relative path.
 */
export function assertSafeShardFilename(filename: string): void {
	const unsafe = (reason: string): never => {
		throw new SafetensorParseError(`Unsafe shard filename in weight_map: "${filename}" (${reason})`);
	};

	if (!filename) {
		unsafe("empty");
	}

	// Percent-decode until stable, so nested encodings can't hide a dot segment or a separator.
	let decoded = filename;
	for (let i = 0; i < 5; i++) {
		let next: string;
		try {
			next = decodeURIComponent(decoded);
		} catch {
			// Malformed percent-escape: the URL parser would keep it verbatim, but nothing legitimate
			// looks like that.
			return unsafe("malformed percent-encoding");
		}
		if (next === decoded) {
			break;
		}
		decoded = next;
	}

	// Validate both the raw and the decoded form: the fetch may see either one depending on how the
	// path is assembled downstream.
	for (const candidate of new Set([filename, decoded])) {
		for (let i = 0; i < candidate.length; i++) {
			const code = candidate.charCodeAt(i);
			if (code <= 0x1f || code === 0x7f) {
				unsafe("control character");
			}
		}
		if (candidate.includes("\\")) {
			unsafe("backslash");
		}
		if (candidate.startsWith("/")) {
			// Also covers protocol-relative `//host/…`.
			unsafe("absolute path");
		}
		if (candidate.slice(0, candidate.indexOf("/") === -1 ? candidate.length : candidate.indexOf("/")).includes(":")) {
			// A colon in the first segment is what makes the URL parser see a scheme (`https:…`) or a
			// Windows drive letter.
			unsafe("scheme-like first path segment");
		}
		for (const segment of candidate.split("/")) {
			if (segment === "." || segment === "..") {
				unsafe("dot segment");
			}
		}
	}
}

/**
 * Defense in depth: the download URL is built by string interpolation, so encode each path segment
 * of the (already validated) filename rather than trusting it to be URL-safe.
 */
export function encodeShardFilename(filename: string): string {
	return filename.split("/").map(encodeURIComponent).join("/");
}

async function fetchAllHeaders(
	path: string,
	filenames: string[],
	params: {
		repo: RepoDesignation;
		revision?: string;
		hubUrl?: string;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<SafetensorsShardedHeaders> {
	const pathPrefix = path.slice(0, path.lastIndexOf("/") + 1);
	if (filenames.length > MAX_SHARD_COUNT) {
		throw new SafetensorParseError(
			`Too many shard files (${filenames.length}). Maximum supported is ${MAX_SHARD_COUNT}.`,
		);
	}
	for (const filename of filenames) {
		assertSafeShardFilename(filename);
	}
	if (!filenames.length) {
		return {};
	}
	const paths = filenames.map((filename) => pathPrefix + filename);
	// Only the first shard goes through the per-file resolve probe: it gives us the xet refresh URL,
	// shared by the whole repo. The other shards' xet hashes come from batched paths-info calls.
	const firstBlob = await downloadFile({ ...params, path: paths[0] });
	const firstXetBlob = firstBlob instanceof XetBlob ? firstBlob : undefined;
	const otherInfos = firstXetBlob
		? await Promise.all(
				chunk(paths.slice(1), PATHS_INFO_BATCH_SIZE).map((batch) =>
					pathsInfo({ ...params, paths: batch }).catch(() => []),
				),
			)
		: [];
	const infoByPath = new Map(otherInfos.flat().map((info) => [info.path, info]));

	const shardedMap: SafetensorsShardedHeaders = Object.fromEntries(
		await promisesQueue(
			filenames.map((filename, i) => async () => {
				const path = paths[i];
				const info = infoByPath.get(path);
				const blob =
					i === 0
						? firstBlob
						: firstXetBlob && info?.xetHash
							? new XetBlob({
									fetch: firstXetBlob.fetch,
									refreshUrl: firstXetBlob.refreshUrl,
									accessToken: firstXetBlob.accessToken,
									hash: info.xetHash,
									size: info.size,
								})
							: await downloadFile({ ...params, path });
				return [filename, await parseHeaderFromBlob(path, blob)] satisfies [string, SafetensorsFileHeader];
			}),
			PARALLEL_DOWNLOADS,
		),
	);
	return shardedMap;
}

/**
 * The Hub serves the headers of every shard of a sharded model on `main` in a single request.
 *
 * Returns undefined when it can't (other revisions, endpoint unavailable...), to fall back to fetching each shard header.
 */
async function fetchShardedHeadersFromHub(
	path: string,
	params: {
		repo: RepoDesignation;
		revision?: string;
		hubUrl?: string;
		useSafetensorsMetadataEndpoint?: boolean;
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<{ index: SafetensorsIndexJson; headers: SafetensorsShardedHeaders } | undefined> {
	const repoId = toRepoId(params.repo);
	if (params.useSafetensorsMetadataEndpoint === false || (params.revision && params.revision !== "main")) {
		return undefined;
	}
	const accessToken = checkCredentials(params);
	try {
		const res = await (params.fetch ?? fetch)(
			`${params.hubUrl ?? HUB_URL}/api/models/${repoId.name}/safetensors-metadata/${encodeShardFilename(path)}`,
			{ headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {} },
		);
		if (!res.ok) {
			return undefined;
		}
		const { index, headers }: { index: SafetensorsIndexJson; headers: SafetensorsShardedHeaders } = await res.json();
		// Same guards as when fetching each shard header: a failing check falls back to that path, which then throws
		if (Object.keys(headers).length > MAX_SHARD_COUNT) {
			return undefined;
		}
		for (const [filename, header] of Object.entries(headers)) {
			assertSafeShardFilename(filename);
			for (const [tensorName, info] of typedEntries(omit(header, "__metadata__"))) {
				validateTensorEntry(filename, tensorName, info, undefined);
			}
		}
		// The response leaves out the index's weight_map, which repeats the tensor names of the shard headers
		const weightMap = Object.fromEntries(
			Object.entries(headers).flatMap(([filename, header]) =>
				Object.keys(header)
					.filter((name) => name !== "__metadata__")
					.map((name) => [name, filename]),
			),
		);
		return {
			index: Object.keys(weightMap).length <= MAX_WEIGHT_MAP_ENTRIES ? { ...index, weight_map: weightMap } : index,
			headers,
		};
	} catch {
		return undefined;
	}
}

/**
 * Reads the `total_parameters` shortcut from the header/index metadata. It's self-reported and
 * the Hub displays it verbatim, bypassing the header validation above — so cap it at the
 * computed count when we have one (a no-op for well-formed files, where the two agree).
 */
export function parseTotalParameters(value: string | number | undefined, computedTotal?: number): number | undefined {
	if (!value) {
		return undefined;
	}
	const parsed = typeof value === "number" ? value : parseInt(value);
	if (!Number.isFinite(parsed) || parsed < 0) {
		return undefined;
	}
	if (computedTotal !== undefined && parsed > computedTotal) {
		return computedTotal;
	}
	return parsed;
}

interface SafetensorsLocation {
	path: string;
	sharded: boolean;
}

/// Extra weight locations to probe for specific libraries, beyond the root-level
/// model.safetensors[.index.json]. Add an entry here to support a new library's layout.
const LIBRARY_WEIGHT_CANDIDATES: Record<string, Array<{ single: string; index: string }>> = {
	// diffusers keeps the main module (the diffusion transformer / U-Net) under a subfolder,
	// or at the repo root for single-component repos (ControlNets, standalone VAEs). This matches
	// how a diffusion model's size is conventionally reported: the diffusion transformer / U-Net,
	// not the sum of VAE + text encoders.
	diffusers: [
		...DIFFUSERS_WEIGHTS_SUBFOLDERS.map((folder) => ({
			single: `${folder}/${DIFFUSERS_SAFETENSORS_FILE}`,
			index: `${folder}/${DIFFUSERS_SAFETENSORS_INDEX_FILE}`,
		})),
		{ single: DIFFUSERS_SAFETENSORS_FILE, index: DIFFUSERS_SAFETENSORS_INDEX_FILE },
	],
};

/**
 * Analyze model.safetensors.index.json or model.safetensors from a model hosted
 * on Hugging Face using smart range requests to extract its metadata.
 */
export async function parseSafetensorsMetadata(
	params: {
		/** Only models are supported */
		repo: RepoDesignation;
		/**
		 * Relative file path to safetensors file inside `repo`. Defaults to `SAFETENSORS_FILE` or `SAFETENSORS_INDEX_FILE` (whichever one exists).
		 */
		path?: string;
		/**
		 * Will include SafetensorsParseFromRepo["parameterCount"], an object containing the number of parameters for each DType
		 *
		 * @default false
		 */
		computeParametersCount: true;
		/**
		 * Library hint (e.g. the repo's `library_name`) selecting where to look for weights.
		 * `"diffusers"` resolves the main module under `transformer/`/`unet/`/root; unknown or empty
		 * keeps the default root-level `model.safetensors[.index.json]`. Ignored when `path` is set.
		 *
		 * @default undefined
		 */
		library?: string;
		hubUrl?: string;
		revision?: string;
		/**
		 * For sharded models on `main`, get every shard header from the Hub in a single request when it serves them.
		 * Set to false to always fetch each shard header, e.g. when running on the Hub itself, so it doesn't call back into it.
		 *
		 * @default true
		 */
		useSafetensorsMetadataEndpoint?: boolean;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<SetRequired<SafetensorsParseFromRepo, "parameterCount">>;
export async function parseSafetensorsMetadata(
	params: {
		/** Only models are supported */
		repo: RepoDesignation;
		path?: string;
		/**
		 * Will include SafetensorsParseFromRepo["parameterCount"], an object containing the number of parameters for each DType
		 *
		 * @default false
		 */
		computeParametersCount?: boolean;
		/**
		 * Library hint (e.g. the repo's `library_name`) selecting where to look for weights.
		 * `"diffusers"` resolves the main module under `transformer/`/`unet/`/root; unknown or empty
		 * keeps the default root-level `model.safetensors[.index.json]`. Ignored when `path` is set.
		 *
		 * @default undefined
		 */
		library?: string;
		hubUrl?: string;
		revision?: string;
		/**
		 * For sharded models on `main`, get every shard header from the Hub in a single request when it serves them.
		 * Set to false to always fetch each shard header, e.g. when running on the Hub itself, so it doesn't call back into it.
		 *
		 * @default true
		 */
		useSafetensorsMetadataEndpoint?: boolean;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<SafetensorsParseFromRepo>;
export async function parseSafetensorsMetadata(
	params: {
		repo: RepoDesignation;
		path?: string;
		computeParametersCount?: boolean;
		library?: string;
		hubUrl?: string;
		revision?: string;
		useSafetensorsMetadataEndpoint?: boolean;
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
	} & Partial<CredentialsParams>,
): Promise<SafetensorsParseFromRepo> {
	const repoId = toRepoId(params.repo);

	if (repoId.type !== "model") {
		throw new TypeError("Only model repos should contain safetensors files.");
	}

	// Fetch model config for quantization and routing information
	const modelConfig = params.computeParametersCount ? await fetchModelConfig(params) : null;

	// Resolve which file to parse, in order:
	//  1. An explicit `params.path` (single file or sharded index, detected from the filename).
	//  2. The conventional root-level `model.safetensors` / `model.safetensors.index.json`.
	//  3. Library-specific locations selected by `params.library` (see LIBRARY_WEIGHT_CANDIDATES).
	//     Unknown or empty libraries add no extra locations.
	let location: SafetensorsLocation | undefined;
	if (params.path) {
		if (RE_SAFETENSORS_FILE.test(params.path)) {
			location = { path: params.path, sharded: false };
		} else if (RE_SAFETENSORS_INDEX_FILE.test(params.path)) {
			location = { path: params.path, sharded: true };
		}
	} else {
		const candidates: Array<{ single: string; index: string }> = [
			{ single: SAFETENSORS_FILE, index: SAFETENSORS_INDEX_FILE },
			...(params.library ? (LIBRARY_WEIGHT_CANDIDATES[params.library] ?? []) : []),
		];
		for (const { single, index } of candidates) {
			if (await fileExists({ ...params, path: single })) {
				location = { path: single, sharded: false };
				break;
			}
			if (await fileExists({ ...params, path: index })) {
				location = { path: index, sharded: true };
				break;
			}
		}
	}

	if (location && !location.sharded) {
		const header = await parseSingleFile(location.path, params);
		// One shard holds only some of the experts.
		const isExplicitShard = Boolean(
			params.path && parseSafetensorsShardFilename(location.path.split("/").at(-1) ?? ""),
		);
		const paramStats = params.computeParametersCount
			? parameterStats([header], modelConfig, header.__metadata__?.total_parameters, isExplicitShard)
			: undefined;
		return {
			sharded: false,
			header,
			...paramStats,
			filepaths: [location.path],
		};
	} else if (location) {
		const path = location.path;
		const fromHub = await fetchShardedHeadersFromHub(path, params);
		const { index, shardFilenames } = fromHub
			? { index: fromHub.index, shardFilenames: Object.keys(fromHub.headers) }
			: await parseShardedIndex(path, params);
		const shardedMap = fromHub?.headers ?? (await fetchAllHeaders(path, shardFilenames, params));
		const pathPrefix = path.slice(0, path.lastIndexOf("/") + 1);

		const paramStats = params.computeParametersCount
			? parameterStats(Object.values(shardedMap), modelConfig, index.metadata?.total_parameters)
			: undefined;
		return {
			sharded: true,
			index,
			headers: shardedMap,
			...paramStats,
			filepaths: [path, ...Object.keys(shardedMap).map((filename) => pathPrefix + filename)],
		};
	} else {
		throw new Error("model id does not seem to contain safetensors weights");
	}
}

// Unknown codecs can leave a storage count that looks plausible. Preserve the
// required per-dtype counts, but don't derive a component breakdown or MoE from it.
function parameterStats(
	headers: SafetensorsFileHeader[],
	modelConfig: ModelConfig | null,
	reportedTotal: string | number | undefined,
	isExplicitShard = false,
) {
	const quantConfig =
		getModelQuantizationConfig(modelConfig) ?? getModelQuantizationConfig(modelConfig?.text_config ?? null);
	const expertDtype = modelConfig?.expert_dtype ?? modelConfig?.text_config?.expert_dtype;
	const { parameterCount, unreliable, tensors } = countParameters(headers, quantConfig, expertDtype, !isExplicitShard);
	const parameterTotal = parseTotalParameters(reportedTotal, sum(Object.values(parameterCount)));
	if (unreliable) {
		return { parameterCount, parameterTotal, parameterCountUnreliable: true as const };
	}
	const parts = findComponentTensors(headers, modelConfig, quantConfig, expertDtype);
	return {
		parameterCount,
		parameterTotal,
		parameterCountByComponent: computeParameterCountByComponent(parts),
		moe: isExplicitShard
			? undefined
			: computeMoeInfo(
					tensors.filter(([name]) => !parts.has(name)),
					modelConfig,
				),
	};
}

export interface QuantizationConfig {
	quant_method?: string;
	moe_quant_algo?: string;
	global_quant_config?: { weight?: { dtype?: string | null } | null };
	layer_quant_config?: Record<string, { weight?: { dtype?: string | null } | null }>;
	layer_type_quant_config?: Record<string, { weight?: { dtype?: string | null } | null }>;
	/** Routed expert precision when it differs from the main quantizer (e.g. FP4 experts with FP8 attention). */
	expert_dtype?: string;
	/**
	 * Same role as `expert_dtype` under another name: MiMo-V2.6 is `quant_method: "fp8"` for its
	 * dense layers but stores the routed experts as `store_dtype: "mxfp4"`, packed two per `U8`.
	 */
	store_dtype?: string;
	/** MLX quantization mode (e.g. `affine`); MLX configs do not declare `quant_method`. */
	mode?: string;
	group_size?: number;
	modules_to_not_convert?: string[];
	bits?: number;
	load_in_4bit?: boolean;
	load_in_8bit?: boolean;
	// compressed-tensors specific
	format?: string;
	config_groups?: Record<
		string,
		{ format?: string | null; targets?: string[]; weights?: { num_bits?: number } | null }
	>;
	/**
	 * compressed-tensors names its exclusion list `ignore` rather than `modules_to_not_convert`,
	 * using the same `re:`-prefixed target syntax as `config_groups[].targets`.
	 */
	ignore?: string[];
	/**
	 * NVIDIA ModelOpt (`quant_method: "modelopt"`) algorithm, e.g. `"NVFP4"`, `"W4A16_NVFP4"`, `"FP8"`,
	 * or `"MIXED_PRECISION"` — in which case the per-module algorithm is in `quantized_layers`.
	 */
	quant_algo?: string;
	/** ModelOpt mixed-precision: module name (or a parent module, e.g. `…mlp.experts`) -> its algorithm. */
	quantized_layers?: Record<string, { quant_algo?: string }>;
}

export interface MlxQuantizationConfig extends QuantizationConfig {
	[key: string]: unknown;
}

function getQuantizationMethod(quantConfig: QuantizationConfig | undefined): string | undefined {
	return typeof quantConfig?.quant_method === "string" ? quantConfig.quant_method.toLowerCase() : undefined;
}

/** `config.json` fields declaring the parts in `SafetensorsParameterCountByComponent`. */
interface ComponentConfig {
	/** Qwen n-gram table */
	ngram_vocab_size_base?: number;
	ple_embed_dim?: number;
	/** LongCat n-gram tables */
	ngram_vocab_size_ratio?: number;
	text_vocab_size?: number;
	hidden_size?: number;
	/** DeepSeek Engram tables */
	engram_num_embeddings?: number[];
	engram_head_dim?: number;
	/** Tencent Hy Engram tables: rows per head, by layer then n-gram size */
	engram_layer_head_vocab_sizes?: Record<string, number[][]>;
	engram_n_embed_per_ngram?: number;
	engram_n_head_per_ngram?: number;
	/** MTP layer count, under its various names */
	mtp_num_hidden_layers?: number;
	num_mtp_layers?: number;
	num_nextn_predict_layers?: number;
	/** MTP modules stored as extra layers come after these */
	num_hidden_layers?: number;
	/** Set when the MTP weights are a DSpark draft model */
	dspark_block_size?: number;
	/** DFly draft layers, under `dfly_layers` */
	dfly_num_hidden_layers?: number;
}

export interface ModelConfig extends MoeModelConfig {
	/** Current MLX format, optionally with per-module overrides keyed by module name. */
	quantization?: MlxQuantizationConfig;
	quantization_config?: QuantizationConfig | MlxQuantizationConfig;
	text_config?: Pick<ModelConfig, "expert_dtype" | "quantization" | "quantization_config"> & MoeConfigFields;
	/**
	 * Some MoEs store their experts at a narrower precision than the rest of the model and declare
	 * it here, outside `quantization_config` (e.g. DeepSeek-V4). Used as a fallback when the
	 * quantization config does not declare its own `expert_dtype` (as DeepSeek-V4.1 does).
	 */
	expert_dtype?: string;
}

interface MlxQuantizationParameters {
	bits: number;
	groupSize: number;
	mode: string;
}

const MLX_MODE_DEFAULTS: Readonly<Record<string, { bits: number; groupSize: number }>> = {
	affine: { bits: 4, groupSize: 64 },
	mxfp4: { bits: 4, groupSize: 32 },
	nvfp4: { bits: 4, groupSize: 16 },
	mxfp8: { bits: 8, groupSize: 32 },
};

/** Validates a complete set of MLX parameters. Config is untrusted and defines the safety cap. */
function parseMlxQuantizationParameters(
	bits: unknown,
	groupSize: unknown,
	mode: unknown,
): MlxQuantizationParameters | undefined {
	if (mode !== undefined && typeof mode !== "string") {
		return undefined;
	}
	const normalizedMode = (mode ?? "affine").toLowerCase();
	if (!MLX_QUANTIZATION_MODES.has(normalizedMode)) {
		return undefined;
	}
	const defaults = MLX_MODE_DEFAULTS[normalizedMode];
	const resolvedBits = bits ?? defaults.bits;
	const resolvedGroupSize = groupSize ?? defaults.groupSize;
	if (
		typeof resolvedBits !== "number" ||
		!Number.isInteger(resolvedBits) ||
		typeof resolvedGroupSize !== "number" ||
		!Number.isInteger(resolvedGroupSize)
	) {
		return undefined;
	}

	const valid =
		(normalizedMode === "affine" &&
			MLX_AFFINE_BITS.has(resolvedBits) &&
			MLX_AFFINE_GROUP_SIZES.has(resolvedGroupSize)) ||
		(normalizedMode === "mxfp4" && resolvedBits === 4 && resolvedGroupSize === 32) ||
		(normalizedMode === "nvfp4" && resolvedBits === 4 && resolvedGroupSize === 16) ||
		(normalizedMode === "mxfp8" && resolvedBits === 8 && resolvedGroupSize === 32);
	return valid ? { bits: resolvedBits, groupSize: resolvedGroupSize, mode: normalizedMode } : undefined;
}

function hasMlxParameterFields(value: Record<string, unknown>): boolean {
	return "bits" in value || "group_size" in value || "mode" in value;
}

function hasValidMlxConfiguration(quantConfig: QuantizationConfig & Record<string, unknown>): boolean {
	if (
		hasMlxParameterFields(quantConfig) &&
		parseMlxQuantizationParameters(quantConfig.bits, quantConfig.group_size, quantConfig.mode)
	) {
		return true;
	}
	return Object.values(quantConfig).some(
		(value) =>
			typeof value === "object" &&
			value !== null &&
			hasMlxParameterFields(value as Record<string, unknown>) &&
			Boolean(
				parseMlxQuantizationParameters(
					(value as { bits?: unknown }).bits,
					(value as { group_size?: unknown }).group_size,
					(value as { mode?: unknown }).mode,
				),
			),
	);
}

/**
 * Normalizes MLX's `quantization` convention into the existing quantization dispatch.
 *
 * Current mlx-lm writes both `quantization` and `quantization_config`, but older repositories may
 * only have the latter. Unlike Transformers quantizers, MLX does not write `quant_method`; its
 * recognized `mode` plus a supported bit width is the identifying information.
 */
function getModelQuantizationConfig(modelConfig: ModelConfig | null): QuantizationConfig | undefined {
	const mlxConfig = modelConfig?.quantization;
	const mlxMethod = getQuantizationMethod(mlxConfig);
	if (
		mlxConfig &&
		(mlxConfig.quant_method === undefined || mlxMethod === MLX_QUANTIZATION_METHOD) &&
		hasValidMlxConfiguration(mlxConfig)
	) {
		return {
			...mlxConfig,
			quant_method: MLX_QUANTIZATION_METHOD,
			mode: mlxConfig.mode ?? "affine",
		};
	}

	const quantConfig = modelConfig?.quantization_config;
	const quantMethod = getQuantizationMethod(quantConfig);
	if (quantConfig && (quantConfig.quant_method === undefined || quantMethod === MLX_QUANTIZATION_METHOD)) {
		const mode = quantConfig.mode ?? "affine";
		if (hasValidMlxConfiguration(quantConfig as QuantizationConfig & Record<string, unknown>)) {
			return { ...quantConfig, mode, quant_method: MLX_QUANTIZATION_METHOD };
		}
	}
	return quantConfig;
}

/** Resolves MLX's optional per-module quantization override for one tensor. */
function getMlxQuantizationParameters(
	tensorName: string,
	quantConfig: QuantizationConfig,
): MlxQuantizationParameters | undefined {
	const moduleName = getTensorModuleName(tensorName);
	// Multimodal MLX exports can keep overrides relative to the language model.
	const modules = quantConfig as MlxQuantizationConfig;
	const moduleConfig =
		modules[moduleName] ??
		(moduleName.startsWith("language_model.") ? modules[moduleName.slice("language_model.".length)] : undefined);
	if (moduleConfig === false) {
		return undefined;
	}

	const override =
		typeof moduleConfig === "object" && moduleConfig !== null
			? (moduleConfig as { bits?: unknown; group_size?: unknown; mode?: unknown })
			: undefined;
	return override
		? parseMlxQuantizationParameters(override.bits, override.group_size, override.mode)
		: parseMlxQuantizationParameters(quantConfig.bits, quantConfig.group_size, quantConfig.mode);
}

function getTensorModuleName(tensorName: string): string {
	const suffixIndex = tensorName.lastIndexOf(".");
	return suffixIndex === -1 ? tensorName : tensorName.slice(0, suffixIndex);
}

/**
 * Identifies actual MLX-packed modules across all shards. A global MLX config only applies where
 * the serialized weights contain the sibling `.scales` tensor mlx-lm itself uses as its signal;
 * affine modules also require their serialized zero points (`.biases`). Requiring a U32 `.weight`
 * avoids dropping an unrelated learned tensor merely because its name ends in `.scales` or `.biases`.
 */
function getMlxQuantizedModules(
	headers: SafetensorsFileHeader[],
	quantConfig?: QuantizationConfig,
): ReadonlySet<string> | undefined {
	if (!quantConfig || getQuantizationMethod(quantConfig) !== MLX_QUANTIZATION_METHOD) {
		return undefined;
	}

	const modulesWithScales = new Set<string>();
	const modulesWithBiases = new Set<string>();
	const modulesWithU32Weights = new Set<string>();
	for (const header of headers) {
		for (const [tensorName, info] of typedEntries(omit(header, "__metadata__"))) {
			const suffix = getTensorSuffix(tensorName);
			if (suffix === "scales") {
				modulesWithScales.add(getTensorModuleName(tensorName));
			} else if (suffix === "biases") {
				modulesWithBiases.add(getTensorModuleName(tensorName));
			} else if (suffix === "weight" && info.dtype === "U32") {
				modulesWithU32Weights.add(getTensorModuleName(tensorName));
			}
		}
	}

	const quantizedModules = new Set<string>();
	for (const moduleName of modulesWithU32Weights) {
		const params = getMlxQuantizationParameters(`${moduleName}.weight`, quantConfig);
		if (
			params &&
			modulesWithScales.has(moduleName) &&
			(params.mode !== "affine" || modulesWithBiases.has(moduleName))
		) {
			quantizedModules.add(moduleName);
		}
	}
	return quantizedModules;
}

/**
 * @internal
 * Glob match without RegExp: splits pattern on `*` and checks that each literal
 * segment appears in order within `str`. Avoids RegExp entirely (no ReDoS risk,
 * no SyntaxError from attacker-controlled patterns in config.json).
 */
export function globMatch(pattern: string, str: string): boolean {
	const parts = pattern.split("*");

	if (parts.length === 1) {
		return pattern === str;
	}

	if (!str.startsWith(parts[0])) {
		return false;
	}
	let pos = parts[0].length;

	const lastPart = parts[parts.length - 1];
	if (!str.endsWith(lastPart)) {
		return false;
	}
	const end = str.length - lastPart.length;

	for (let i = 1; i < parts.length - 1; i++) {
		const idx = str.indexOf(parts[i], pos);
		if (idx === -1 || idx + parts[i].length > end) {
			return false;
		}
		pos = idx + parts[i].length;
	}

	return pos <= end;
}

/**
 * Determines if a tensor is quantized based on quantization config and tensor name.
 *
 * Python's transformers uses plain substring matching for `modules_to_not_convert`,
 * so bare names like `"lm_head"` must match `"model.lm_head.weight"`. When the
 * pattern contains a `*` we fall back to proper glob matching for flexibility.
 */
export function isQuantizedTensor(
	tensorName: string,
	quantConfig?: QuantizationConfig,
	mlxQuantizedModules?: ReadonlySet<string>,
): boolean {
	if (!quantConfig) {
		return false;
	}
	if (getQuantizationMethod(quantConfig) === MLX_QUANTIZATION_METHOD) {
		return (
			getMlxQuantizationParameters(tensorName, quantConfig) !== undefined &&
			(mlxQuantizedModules === undefined || mlxQuantizedModules.has(getTensorModuleName(tensorName)))
		);
	}
	// compressed-tensors spells the same concept `ignore`, with `re:`-prefixed targets
	if (quantConfig.ignore?.length) {
		const moduleName = getCompressedTensorsModuleName(tensorName);
		if (quantConfig.ignore.some((target) => matchesCompressedTensorsTarget(target, moduleName))) {
			return false;
		}
	}
	const patterns = quantConfig.modules_to_not_convert;
	if (!patterns?.length) {
		return true;
	}
	return !patterns.some((pattern) =>
		pattern.includes("*") ? globMatch(pattern, tensorName) : tensorName.includes(pattern),
	);
}

/**
 * @internal
 * Matches a module name against a compressed-tensors target.
 *
 * Targets are either exact module names, class names (e.g. `"Linear"`, which we
 * cannot resolve from tensor names and therefore ignore), or Python regexes
 * prefixed with `re:`. To avoid evaluating attacker-controlled RegExp from
 * config.json (ReDoS, SyntaxError — see globMatch), we translate the common
 * regex subset (`.*` wildcard, `^`/`$` anchors, `\.` escapes) to globMatch and
 * treat targets using any other regex syntax as non-matching.
 */
export function matchesCompressedTensorsTarget(target: string, moduleName: string): boolean {
	if (!target.startsWith("re:")) {
		return target === moduleName;
	}
	let pattern = target.slice(3);
	// Python's re.match anchors at the start; only `$` anchors the end.
	if (pattern.startsWith("^")) {
		pattern = pattern.slice(1);
	}
	if (pattern.endsWith("$")) {
		pattern = pattern.slice(0, -1);
	} else {
		pattern += ".*";
	}
	const glob = pattern.replaceAll(".*", "*").replaceAll("\\.", ".");
	if (/[\\+?()[\]{}|^$]/.test(glob)) {
		// unsupported regex syntax — skip this target rather than risk a wrong match
		return false;
	}
	return globMatch(glob, moduleName);
}

/**
 * @internal
 * Keep the numeric fallback for callers that only need a best-effort count.
 */
export function getQuantizationMultiplier(...args: Parameters<typeof resolveQuantizationMultiplier>): number {
	return resolveQuantizationMultiplier(...args) ?? 1;
}

function getCompressedTensorsModuleName(tensorName: string): string {
	const suffixIndex = tensorName.lastIndexOf(".weight");
	return suffixIndex === -1 ? tensorName : tensorName.slice(0, suffixIndex);
}

function resolveCompressedTensorsMultiplier(
	tensorName: string,
	dtype: Dtype,
	quantConfig: QuantizationConfig,
	isUnpackedByte: boolean,
): number | undefined {
	const groups = isRecord(quantConfig.config_groups) ? Object.values(quantConfig.config_groups) : [];
	const moduleName = getCompressedTensorsModuleName(tensorName);
	const matches = groups.filter(
		(g) =>
			Array.isArray(g?.targets) &&
			g.targets.some((target) => typeof target === "string" && matchesCompressedTensorsTarget(target, moduleName)),
	);
	const formatOf = (g: (typeof groups)[number]) => g?.format ?? quantConfig.format;
	const isPacked = (format: unknown): format is string =>
		typeof format === "string" && format.toLowerCase().endsWith("pack-quantized");
	const isInt8 = (format: unknown) => {
		const normalized = typeof format === "string" ? format.toLowerCase() : undefined;
		return normalized === "int-quantized" || normalized === "naive-quantized";
	};
	const isInt8Group = (g: (typeof groups)[number]) => isInt8(formatOf(g)) && (g?.weights?.num_bits ?? 8) === 8;
	const packedWidthOf = (g: (typeof groups)[number]) => g?.weights?.num_bits ?? bitsFromFormatString(formatOf(g));

	if (matches.length > 0) {
		if (isUnpackedByte && matches.every(isInt8Group)) {
			return 1;
		}
		return matches.every((g) => isPacked(formatOf(g)))
			? packingFactor(dtype, uniqueValue(matches.map(packedWidthOf)))
			: undefined;
	}

	// Class targets like "Linear" cannot be matched by name, so establishing 1-per-byte INT8
	// requires a uniform global INT8 format with no conflicting groups.
	if (isUnpackedByte && isInt8(quantConfig.format) && groups.every(isInt8Group)) {
		return 1;
	}

	// Fused projections can have different names from the original targets.
	// For an unmatched packed tensor, all candidate packed widths must agree.
	const hasPackedSuffix = tensorName.endsWith("_packed");
	if (!hasPackedSuffix && (!isPacked(quantConfig.format) || !groups.every((g) => isPacked(formatOf(g))))) {
		return undefined;
	}
	const packedGroups = groups.filter((g) => isPacked(formatOf(g)));
	const bits =
		packedGroups.length > 0 ? uniqueValue(packedGroups.map(packedWidthOf)) : bitsFromFormatString(quantConfig.format);
	return packingFactor(dtype, bits);
}

interface QuarkOverrides {
	exact: Map<string, string | null | undefined>;
	wildcards: Array<[string, string | null | undefined]>;
	unmatchable: Array<string | null | undefined>;
}

const quarkOverridesCache = new WeakMap<QuantizationConfig, QuarkOverrides>();

function getQuarkOverrides(quantConfig: QuantizationConfig): QuarkOverrides {
	const cached = quarkOverridesCache.get(quantConfig);
	if (cached) {
		return cached;
	}
	const overrides: QuarkOverrides = { exact: new Map(), wildcards: [], unmatchable: [] };
	if (isRecord(quantConfig.layer_quant_config)) {
		for (const [pattern, cfg] of Object.entries(quantConfig.layer_quant_config)) {
			const weightDtype = cfg?.weight?.dtype;
			if (/[?[\]]/.test(pattern)) {
				overrides.unmatchable.push(weightDtype);
			} else if (pattern.includes("*")) {
				overrides.wildcards.push([pattern, weightDtype]);
			} else {
				overrides.exact.set(pattern, weightDtype);
			}
		}
	}
	if (isRecord(quantConfig.layer_type_quant_config)) {
		for (const cfg of Object.values(quantConfig.layer_type_quant_config)) {
			overrides.unmatchable.push(cfg?.weight?.dtype);
		}
	}
	quarkOverridesCache.set(quantConfig, overrides);
	return overrides;
}

function resolveQuarkMultiplier(
	tensorName: string,
	dtype: Dtype,
	quantConfig: QuantizationConfig,
	isUnpackedByte: boolean,
): number | undefined {
	if (!isUnpackedByte || !tensorName.endsWith(".weight")) {
		return undefined;
	}
	const moduleName = getTensorModuleName(tensorName);
	const { exact, wildcards, unmatchable } = getQuarkOverrides(quantConfig);

	const matched = [
		...(exact.has(moduleName) ? [exact.get(moduleName)] : []),
		...wildcards.filter(([pattern]) => globMatch(pattern, moduleName)).map(([, format]) => format),
	];
	if (matched.length > 0) {
		return uniqueValue(matched.map((format) => multiplierFromFormatString(dtype, format, isUnpackedByte)));
	}

	const global = multiplierFromFormatString(dtype, quantConfig.global_quant_config?.weight?.dtype, isUnpackedByte);
	if (global === undefined) {
		return undefined;
	}
	// Class-level or unsupported-glob overrides can't be matched by name; allow them only when
	// they declare a native float dtype (never stored in integer tensors) or agree with global.
	const conflicts = unmatchable.some(
		(format) =>
			format != null &&
			!(typeof format === "string" && NATIVE_FLOAT_FORMAT_RE.test(format)) &&
			multiplierFromFormatString(dtype, format, isUnpackedByte) !== global,
	);
	return conflicts ? undefined : global;
}

function resolveMethodMultiplier(
	tensorName: string,
	dtype: Dtype,
	quantConfig: QuantizationConfig,
	expertDtype: string | undefined,
	isUnpackedByte: boolean,
): number | undefined {
	switch (getQuantizationMethod(quantConfig)) {
		case MLX_QUANTIZATION_METHOD:
			// MLX packs quantized weights into U32 containers. `scales` and `biases` are skipped by
			// shouldSkipTensor; singular `.bias` remains a real model parameter.
			return dtype === "U32" && getTensorSuffix(tensorName) === "weight"
				? packingFactor(dtype, getMlxQuantizationParameters(tensorName, quantConfig)?.bits)
				: undefined;

		case "mxfp4":
			// Scales are skipped before this, so any remaining U8 is two packed values.
			return dtype === "U8" ? 2 : undefined;

		case "gptq":
		case "awq":
			if (getTensorSuffix(tensorName) === GPTQ_QWEIGHT_SUFFIX) {
				const bits = quantConfig.bits && quantConfig.bits > 0 ? quantConfig.bits : 4;
				return Math.max(1, Math.floor(32 / bits));
			}
			if (dtype === "U8" && (quantConfig.bits === 4 || quantConfig.bits === 2)) {
				return 8 / quantConfig.bits;
			}
			return isUnpackedByte && quantConfig.bits === 8 ? 1 : undefined;

		case "compressed-tensors":
			return resolveCompressedTensorsMultiplier(tensorName, dtype, quantConfig, isUnpackedByte);

		case "mxfp8":
			return isRoutedExpertTensor(tensorName) && tensorName.endsWith(".weight_packed")
				? packingFactor(dtype, bitsFromFormatString(quantConfig.moe_quant_algo))
				: undefined;

		case "quark":
			return resolveQuarkMultiplier(tensorName, dtype, quantConfig, isUnpackedByte);

		case "modelopt_mixed":
		case "modelopt":
			return tensorName.endsWith(".lookup_table")
				? undefined
				: multiplierFromFormatString(dtype, getModelOptAlgorithm(tensorName, quantConfig), isUnpackedByte);

		case "fp8":
			// Dense fp8 weights live in F8_* dtypes, but some MoEs store routed experts packed in
			// I8/U8 (via `expert_dtype` or `store_dtype`). Never apply this to non-expert buffers.
			return isRoutedExpertTensor(tensorName)
				? packingFactor(dtype, bitsFromFormatString(quantConfig.expert_dtype ?? expertDtype ?? quantConfig.store_dtype))
				: undefined;

		case "bitsandbytes":
			if (quantConfig.load_in_4bit && dtype === "U8") {
				return 2;
			}
			return isUnpackedByte && quantConfig.load_in_8bit ? 1 : undefined;

		case "nvfp4":
			return dtype === "U8" && quantConfig.bits === 4 ? 2 : undefined;

		default: {
			// A bit rate alone does not specify the packing of an unknown codec.
			if (isUnpackedByte && (quantConfig.load_in_8bit || quantConfig.bits === 8)) {
				return 1;
			}
			const packed = quantConfig.format === "packed" && tensorName.endsWith("_packed");
			return dtype === "U8" && (quantConfig.load_in_4bit || (packed && quantConfig.bits === 4)) ? 2 : undefined;
		}
	}
}

/** One means unpacked, a ratio expands packed weights, and undefined means unknown packing. */
function resolveQuantizationMultiplier(
	tensorName: string,
	dtype: Dtype,
	quantConfig?: QuantizationConfig,
	expertDtype?: string,
	mlxQuantizedModules?: ReadonlySet<string>,
): number | undefined {
	if (!INTEGER_CONTAINER_BITS[dtype]) {
		return 1;
	}
	if (UNDECODABLE_PACKED_RE.test(tensorName)) {
		return undefined;
	}
	const isPackedSuffix = PACKED_WEIGHT_SUFFIX_RE.test(tensorName);
	// Routing indices and other integer buffers need no weight decoder.
	const fallback = isPackedSuffix || WEIGHT_SUFFIX_RE.test(tensorName) ? undefined : 1;
	if (!quantConfig || !isQuantizedTensor(tensorName, quantConfig, mlxQuantizedModules)) {
		return fallback;
	}

	const isUnpackedByte = INTEGER_CONTAINER_BITS[dtype] === 8 && !isPackedSuffix;
	return resolveMethodMultiplier(tensorName, dtype, quantConfig, expertDtype, isUnpackedByte) ?? fallback;
}

/**
 * @internal
 * Sums parameters per dtype for one file's header, applying the quantization packing factors and
 * skipping bookkeeping tensors.
 */
export function computeNumOfParamsByDtypeSingleFile(
	header: SafetensorsFileHeader,
	quantConfig?: QuantizationConfig,
	expertDtype?: string,
): Partial<Record<Dtype, number>> {
	return countParameters([header], quantConfig, expertDtype).parameterCount;
}

function countParameters(
	headers: SafetensorsFileHeader[],
	quantConfig?: QuantizationConfig,
	expertDtype?: string,
	collectTensors = false,
) {
	const parameterCount: Partial<Record<Dtype, number>> = {};
	const tensors: [TensorName, TensorInfo, number][] = [];
	let unreliable = false;
	const mlxQuantizedModules = getMlxQuantizedModules(headers, quantConfig);
	for (const header of headers) {
		for (const [name, info] of typedEntries(omit(header, "__metadata__"))) {
			const result = countTensorParameters(name, info, quantConfig, expertDtype, mlxQuantizedModules);
			if (result) {
				unreliable ||= result.unresolved;
				parameterCount[info.dtype] = (parameterCount[info.dtype] ?? 0) + result.count;
				if (collectTensors) {
					tensors.push([name, info, result.count]);
				}
			}
		}
	}
	return { parameterCount, unreliable, tensors };
}

/** Parameters a tensor holds, packed weights expanded; `undefined` if none. */
function countTensorParameters(
	tensorName: string,
	info: TensorInfo,
	quantConfig?: QuantizationConfig,
	expertDtype?: string,
	mlxQuantizedModules?: ReadonlySet<string>,
): { count: number; unresolved: boolean } | undefined {
	if (shouldSkipTensor(tensorName, info.dtype, quantConfig, mlxQuantizedModules)) {
		return undefined;
	}
	if (info.shape.length === 0) {
		return undefined;
	}

	const elements = info.shape.reduce((a, b) => a * b);
	if (!Number.isFinite(elements)) {
		return undefined;
	}
	const multiplier = resolveQuantizationMultiplier(
		tensorName,
		info.dtype,
		quantConfig,
		expertDtype,
		mlxQuantizedModules,
	);
	// Rounded because the packing factor is a ratio, not necessarily a whole number (see
	// `packingFactor`); a parameter count is always an integer.
	return { count: Math.round(elements * (multiplier ?? 1)), unresolved: multiplier === undefined };
}

/** Table rows are rounded up from the declared base (to a prime, for hashing): about +0.002%. */
const COMPONENT_SIZE_TOLERANCE = 0.01;

/** Lookup tables, with the size `config.json` declares for them. */
const LOOKUP_TABLES: Array<{
	component: "ngram" | "engram";
	pattern: RegExp;
	/** NaN when the config does not declare the table */
	declaredSize: (config: ComponentConfig) => number;
}> = [
	{
		/// Qwen
		component: "ngram",
		pattern: /(?:^|\.)ngram_embedding\./,
		declaredSize: (config) => (config.ngram_vocab_size_base ?? NaN) * (config.ple_embed_dim ?? NaN),
	},
	{
		/// LongCat
		component: "ngram",
		pattern: /(?:^|\.)ngram_embeddings\.embedders\./,
		declaredSize: (config) =>
			(config.text_vocab_size ?? NaN) * (config.ngram_vocab_size_ratio ?? NaN) * (config.hidden_size ?? NaN),
	},
	{
		/// DeepSeek
		component: "engram",
		pattern: /(?:^|\.)engram\.embed\./,
		declaredSize: (config) =>
			(Array.isArray(config.engram_num_embeddings) ? sum(config.engram_num_embeddings) : NaN) *
			(config.engram_head_dim ?? NaN),
	},
	{
		/// Tencent Hy
		component: "engram",
		pattern: /(?:^|\.)engram_layer\.multi_head_embedding\./,
		declaredSize: (config) =>
			(sum(Object.values(config.engram_layer_head_vocab_sizes ?? {}).flat(2)) *
				(config.engram_n_embed_per_ngram ?? NaN)) /
			(config.engram_n_head_per_ngram ?? NaN),
	},
];

/** Real sub-configs nest at most two levels deep; the bound is there because config is untrusted. */
const MAX_SUB_CONFIG_DEPTH = 4;

/** `config.json` and its sub-configs (`text_config`, `mtp_config`...) */
function* walkConfigs(config: unknown, depth = 0): Generator<ComponentConfig> {
	if (config && typeof config === "object" && !Array.isArray(config) && depth <= MAX_SUB_CONFIG_DEPTH) {
		yield config;
		for (const value of Object.values(config)) {
			yield* walkConfigs(value, depth + 1);
		}
	}
}

/** Tensor name to its part and parameter count */
type ComponentTensors = Map<TensorName, { component: keyof SafetensorsParameterCountByComponent; parameters: number }>;

/**
 * @internal
 * Tensors of the parts `config.json` declares beside the main network, counted with the
 * `parameterCount` rules.
 */
export function findComponentTensors(
	headers: SafetensorsFileHeader[],
	/** Parsed `config.json` */
	modelConfig: object | null,
	quantConfig?: QuantizationConfig,
	expertDtype?: string,
): ComponentTensors {
	const configs = [...walkConfigs(modelConfig)];
	const tensors = headers.flatMap((header) => typedEntries(omit(header, "__metadata__")));
	const mlxQuantizedModules = getMlxQuantizedModules(headers, quantConfig);

	const isDspark = configs.some((config) => config.dspark_block_size);
	/// a count of 0 still names the head: some checkpoints keep its weights
	const declaresMtp =
		isDspark ||
		configs.some(
			(config) =>
				config.mtp_num_hidden_layers != null ||
				config.num_mtp_layers != null ||
				config.num_nextn_predict_layers != null,
		);

	/// DeepSeek-V3 layout: MTP modules are extra layers after `num_hidden_layers`, the only ones with an `enorm`
	const mtpLayers = new Map<string, number>();
	for (const [tensorName] of tensors) {
		const layer = /^((?:.*\.)?layers\.(\d+)\.)enorm\./.exec(tensorName);
		if (layer) {
			mtpLayers.set(layer[1], Number(layer[2]));
		}
	}
	const mtpLayerPrefixes = configs.some(
		(config) =>
			config.num_nextn_predict_layers === mtpLayers.size &&
			[...mtpLayers.values()].every((index) => index >= (config.num_hidden_layers ?? NaN)),
	)
		? [...mtpLayers.keys()]
		: [];

	const dflyLayers = new Set<string>();
	for (const [tensorName] of tensors) {
		const layer = /(?:^|\.)dfly_layers\.(\d+)\./.exec(tensorName);
		if (layer) {
			dflyLayers.add(layer[1]);
		}
	}
	const hasDfly = dflyLayers.size > 0 && configs.some((config) => config.dfly_num_hidden_layers === dflyLayers.size);

	const tableTensors = LOOKUP_TABLES.map(() => new Map<TensorName, number>());
	const speculatorTensors = new Map<TensorName, number>();
	const dflyTensors = new Map<TensorName, number>();
	for (const [tensorName, info] of tensors) {
		const table = LOOKUP_TABLES.findIndex(({ pattern }) => pattern.test(tensorName));
		const isSpeculator =
			(declaresMtp && /(?:^|\.)mtp\./.test(tensorName)) ||
			mtpLayerPrefixes.some((prefix) => tensorName.startsWith(prefix));
		const isDfly = hasDfly && /(?:^|\.)dfly_layers\./.test(tensorName);
		if (table !== -1 || isSpeculator || isDfly) {
			const size = countTensorParameters(tensorName, info, quantConfig, expertDtype, mlxQuantizedModules)?.count ?? 0;
			(table !== -1 ? tableTensors[table] : isSpeculator ? speculatorTensors : dflyTensors).set(tensorName, size);
		}
	}

	const found: ComponentTensors = new Map();
	LOOKUP_TABLES.forEach(({ component, declaredSize }, table) => {
		const size = sum([...tableTensors[table].values()]);
		if (
			size &&
			configs.some((config) => Math.abs(size - declaredSize(config)) <= declaredSize(config) * COMPONENT_SIZE_TOLERANCE)
		) {
			for (const [tensorName, parameters] of tableTensors[table]) {
				found.set(tensorName, { component, parameters });
			}
		}
	});
	for (const [tensorName, parameters] of speculatorTensors) {
		found.set(tensorName, { component: isDspark ? "dspark" : "mtp", parameters });
	}
	for (const [tensorName, parameters] of dflyTensors) {
		found.set(tensorName, { component: "dfly", parameters });
	}
	return found;
}

/** @internal */
export function computeParameterCountByComponent(
	componentTensors: ComponentTensors,
): SafetensorsParameterCountByComponent | undefined {
	const counts: SafetensorsParameterCountByComponent = {};
	for (const { component, parameters } of componentTensors.values()) {
		if (parameters) {
			counts[component] = (counts[component] ?? 0) + parameters;
		}
	}
	return Object.keys(counts).length ? counts : undefined;
}

function getTensorSuffix(tensorName: string): string {
	const lastDotIndex = tensorName.lastIndexOf(".");
	return lastDotIndex === -1 ? tensorName : tensorName.slice(lastDotIndex + 1);
}

function matchesAuxiliaryRule(tensorName: string, dtype: Dtype, rule: AuxiliaryTensorRule): boolean {
	return (
		(!rule.dtype || rule.dtype === dtype) &&
		(!rule.routedExpertOnly || isRoutedExpertTensor(tensorName)) &&
		rule.suffixes.some((suffix) => tensorName.endsWith(suffix))
	);
}

function shouldSkipTensor(
	tensorName: string,
	dtype: Dtype,
	quantConfig?: QuantizationConfig,
	mlxQuantizedModules?: ReadonlySet<string>,
): boolean {
	// Exponent-only dtypes only ever hold MX block scales, so they're never parameters — true even
	// with no quantization_config at all, since a model can ship scales without declaring a config.
	if (SCALE_ONLY_DTYPES.has(dtype)) {
		return true;
	}
	if (!quantConfig) {
		return false;
	}
	// Scales / zero-points accompanying quantized weights are bookkeeping, not parameters.
	const suffix = getTensorSuffix(tensorName);
	if (QUANTIZATION_AUXILIARY_SUFFIXES.includes(suffix)) {
		return true;
	}
	const quantMethod = getQuantizationMethod(quantConfig);
	if (!quantMethod) {
		return false;
	}

	if (quantMethod === MLX_QUANTIZATION_METHOD && isQuantizedTensor(tensorName, quantConfig, mlxQuantizedModules)) {
		const mode = getMlxQuantizationParameters(tensorName, quantConfig)?.mode;
		return suffix === "scales" || (suffix === "biases" && mode === "affine");
	}
	if (quantMethod === "bitsandbytes") {
		return BITSANDBYTES_AUXILIARY_SUFFIXES.includes(suffix) || suffix.startsWith(BITSANDBYTES_QUANT_STATE_PREFIX);
	}
	if (quantMethod === "gptq" || quantMethod === "awq") {
		return isQuantizedTensor(tensorName, quantConfig) && GPTQ_AWQ_AUXILIARY_SUFFIXES.includes(suffix);
	}

	return AUXILIARIES_BY_METHOD.get(quantMethod)?.some((rule) => matchesAuxiliaryRule(tensorName, dtype, rule)) ?? false;
}
