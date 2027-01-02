import type { MetadataValue, Version, GGUFMetadata, GGUFTypedMetadata, GGUFTensorInfo, GGUFParseOutput } from "./types";
import { GGUFValueType } from "./types";
import { GGML_QUANT_TYPE_SIZES } from "./quant-descriptions";
import { isBackend } from "./utils/isBackend";
import { promisesQueue } from "./utils/promisesQueue";

export type {
	MetadataBaseValue,
	MetadataValue,
	Version,
	GGUFMetadata,
	GGUFTypedMetadata,
	GGUFTensorInfo,
	GGUFParseOutput,
	GGUFMetadataOptions,
} from "./types";
export { GGUFValueType, GGMLQuantizationType, Architecture } from "./types";
export { GGUF_QUANT_DESCRIPTIONS } from "./quant-descriptions";
export {
	parseGGUFQuantLabel,
	GGUF_QUANT_RE,
	GGUF_QUANT_RE_GLOBAL,
	GGUF_QUANT_ORDER,
	findNearestQuantType,
	GGMLFileQuantizationType,
} from "@huggingface/tasks";

export const RE_GGUF_FILE = /\.gguf$/;
export const RE_GGUF_SHARD_FILE = /^(?<prefix>.*?)-(?<shard>\d{5})-of-(?<total>\d{5})\.gguf$/;
const GGUF_DEFAULT_ALIGNMENT = 32; // defined in ggml.h

/**
 * Safety limits to prevent OOM from crafted GGUF files (CWE-770).
 * Values are set well above any known real-world model (e.g. Kimi-K2.5 at 1T params,
 * 160K vocab, 384 experts) while still preventing billion-element allocations.
 */
const MAX_METADATA_ARRAY_LENGTH = 1_000_000;
const MAX_KV_COUNT = 100_000;
const MAX_TENSOR_COUNT = 10_000_000;
const MAX_STRING_LENGTH = 10_000_000; // 10MB per string (CWE-770)
const MAX_TENSOR_NDIMS = 8; // GGML supports up to 4, be generous (CWE-770)
/**
 * Upper bound on a single tensor dimension (CWE-1284).
 *
 * Dimensions are `uint64` on the wire and were previously multiplied together unchecked, so a
 * handful of `0xFFFFFFFFFFFFFFFF` dims in a 70-byte file produced a parameter count of 3.4e38.
 * Every other limit here bounds a *count* (how many tensors / keys / dims); none bounded a dim's
 * *value*, which is what made the "largest model on the Hub" listings possible.
 *
 * 2^32 is absurdly generous — the largest dimension in a real model is a vocab size, O(10^5).
 */
const MAX_TENSOR_DIM = 2 ** 32;
/**
 * Smallest number of bits per weight any GGML quantization achieves (IQ1_S is ~1.56 bpw, TQ1_0
 * ~1.69). Used as the floor when checking a declared parameter count against the file size: at
 * 1 bit per parameter the count can never exceed `fileSize * 8`, whatever the quantization.
 */
const MIN_BITS_PER_PARAMETER = 1;
const MAX_ARRAY_RECURSION_DEPTH = 4; // nested ARRAY-of-ARRAY depth limit (CWE-674)
const MAX_CHUNK_FETCHES_PER_VALUE = 30; // prevent infinite fetch loop (CWE-835)
const GGML_PAD = (x: number, n: number) => (x + n - 1) & ~(n - 1); // defined in ggml.h
const PARALLEL_DOWNLOADS = 20;

function padToAlignment(value: bigint, alignment: bigint): bigint {
	const zero = BigInt(0);
	const remainder = value % alignment;
	return remainder === zero ? value : value + (alignment - remainder);
}

/**
 * Validates tensor metadata against GGUF / ggml structural invariants when `validate` is enabled:
 * known GGML types, row-length divisibility by block size, sequential aligned data offsets, and file bounds.
 */
function validateTensorStructure(
	tensorInfos: GGUFTensorInfo[],
	alignment: bigint,
	tensorInfoEndBeforePadOffset: bigint,
	tensorDataOffset: bigint,
	fileSize: number | undefined,
): void {
	const zero = BigInt(0);
	const one = BigInt(1);

	if (fileSize !== undefined && tensorInfoEndBeforePadOffset > BigInt(fileSize)) {
		throw new Error(
			`GGUF header and tensor info extend past end of file (${tensorInfoEndBeforePadOffset} > ${fileSize})`,
		);
	}

	let expectedOffset = zero;
	const tensorByteSizes: bigint[] = [];

	for (const tensor of tensorInfos) {
		if (!Object.hasOwn(GGML_QUANT_TYPE_SIZES, tensor.dtype)) {
			throw new Error(`Tensor "${tensor.name}" has invalid ggml type ${tensor.dtype}`);
		}
		const { blockSize, typeSize } = GGML_QUANT_TYPE_SIZES[tensor.dtype];
		const blockSizeBig = BigInt(blockSize);
		const rowElements = tensor.shape[0] ?? one;
		if (rowElements % blockSizeBig !== zero) {
			throw new Error(`Tensor "${tensor.name}" row length ${rowElements} is not a multiple of block size ${blockSize}`);
		}
		if (tensor.offset !== expectedOffset) {
			throw new Error(`Tensor "${tensor.name}" has offset ${tensor.offset}, expected ${expectedOffset}`);
		}

		const numElements = tensor.shape.reduce((acc, dim) => acc * dim, one);
		const byteSize = (numElements / blockSizeBig) * BigInt(typeSize);
		tensorByteSizes.push(byteSize);
		expectedOffset += padToAlignment(byteSize, alignment);
	}

	if (fileSize !== undefined) {
		const totalFileBytes = BigInt(fileSize);
		if (tensorInfos.length > 0 && tensorDataOffset > totalFileBytes) {
			throw new Error(`Tensor data offset ${tensorDataOffset} extends past end of file (${fileSize})`);
		}
		for (let i = 0; i < tensorInfos.length; i++) {
			const tensor = tensorInfos[i];
			const endOffset = tensorDataOffset + tensor.offset + tensorByteSizes[i];
			if (endOffset > totalFileBytes) {
				throw new Error(`Tensor "${tensor.name}" data extends past end of file (${endOffset} > ${fileSize})`);
			}
		}
	}
}

/**
 * GGUF magic number: "GGUF" in bytes
 * Must be `GGUF` at the byte level: `0x47` `0x47` `0x55` `0x46`.
 */
const GGUF_MAGIC_NUMBER = new Uint8Array([0x47, 0x47, 0x55, 0x46]);

export interface GgufShardFileInfo {
	prefix: string;
	shard: string;
	total: string;
}

export function parseGgufShardFilename(filename: string): GgufShardFileInfo | null {
	const match = RE_GGUF_SHARD_FILE.exec(filename);
	if (match && match.groups) {
		return {
			prefix: match.groups["prefix"],
			shard: match.groups["shard"],
			total: match.groups["total"],
		};
	}
	return null;
}

const isVersion = (version: number): version is Version => version === 1 || version === 2 || version === 3;

function isGGUFValueType(n: number): n is GGUFValueType {
	return typeof GGUFValueType[n] === "string";
}

const HTTP_CHUNK_SIZE = 2 * 10 ** 6; /// 2MB
const HTTP_DATA_LEEWAY = 5 * 10 ** 5; /// 500kb
const HTTP_TOTAL_MAX_SIZE = 50 * 10 ** 6; /// 50MB

/**
 * Internal stateful instance to fetch ranges of HTTP data when needed
 */
class RangeView {
	protected chunk: number;
	private buffer: ArrayBuffer;
	private dataView: DataView;
	/**
	 * Total size of the underlying file, once known. Comes for free from the `Content-Range` of the
	 * first range request; `undefined` when the server doesn't report it (in which case size-based
	 * validation is skipped rather than guessed).
	 */
	protected totalFileSize?: number;

	get view(): DataView {
		return this.dataView;
	}

	get fileSize(): number | undefined {
		return this.totalFileSize;
	}

	constructor(
		public uri: string,
		private params?: {
			/**
			 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
			 */
			fetch?: typeof fetch;
			additionalFetchHeaders?: Record<string, string>;
		},
	) {
		this.chunk = 0;
		/// TODO(fix typing)
		// eslint-disable-next-line @typescript-eslint/ban-ts-comment
		// @ts-ignore
		this.buffer = new ArrayBuffer(0, { maxByteLength: HTTP_TOTAL_MAX_SIZE });
		this.dataView = new DataView(this.buffer);
	}
	/**
	 * Fetch a new chunk from the server
	 */
	async fetchChunk() {
		const range = [this.chunk * HTTP_CHUNK_SIZE, (this.chunk + 1) * HTTP_CHUNK_SIZE - 1];
		const response = await (this.params?.fetch ?? fetch)(this.uri, {
			headers: {
				...(this.params?.additionalFetchHeaders ?? {}),
				Range: `bytes=${range[0]}-${range[1]}`,
			},
		});
		// "bytes 0-999/49501056" — the total is the only part we want, and it costs no extra request
		const contentRange = response.headers.get("content-range");
		const total = contentRange?.match(/\/\s*(\d+)\s*$/)?.[1];
		if (total !== undefined) {
			const parsed = Number(total);
			if (Number.isSafeInteger(parsed) && parsed >= 0) {
				this.totalFileSize = parsed;
			}
		}
		const buf = new Uint8Array(await response.arrayBuffer());
		this.appendBuffer(buf);
		this.chunk += 1;
	}
	/**
	 * Append new data into the buffer
	 */
	appendBuffer(buf: Uint8Array) {
		/// TODO(fix typing)
		// eslint-disable-next-line @typescript-eslint/ban-ts-comment
		// @ts-ignore
		if (ArrayBuffer.prototype.resize) {
			/// TODO(fix typing)
			// eslint-disable-next-line @typescript-eslint/ban-ts-comment
			// @ts-ignore
			this.buffer.resize((this.chunk + 1) * HTTP_CHUNK_SIZE);
			new Uint8Array(this.buffer).set(buf, this.chunk * HTTP_CHUNK_SIZE);
		} else {
			// If the browser does not support ArrayBuffer.resize, we fallback to this polyfill version
			/// TODO(fix typing)
			// eslint-disable-next-line @typescript-eslint/ban-ts-comment
			// @ts-ignore
			const newBuffer = new ArrayBuffer((this.chunk + 1) * HTTP_CHUNK_SIZE, { maxByteLength: HTTP_TOTAL_MAX_SIZE });
			const arrView = new Uint8Array(newBuffer);
			arrView.set(new Uint8Array(this.buffer));
			arrView.set(buf, this.chunk * HTTP_CHUNK_SIZE);
			this.buffer = newBuffer;
			this.dataView = new DataView(this.buffer);
		}
	}
	/**
	 * Check whether we need to fetch a new chunk
	 */
	async fetchChunkIfNeeded(offset: number) {
		if (this.dataView.byteLength - offset < HTTP_DATA_LEEWAY) {
			await this.fetchChunk();
		}
	}
}

/**
 * Internal stateful instance to read ranges of local file when needed.
 * Only usable in with nodejs FS API.
 */
class RangeViewLocalFile extends RangeView {
	/**
	 * Read a new chunk from local file system.
	 */
	override async fetchChunk(): Promise<void> {
		const { FileBlob } = await import("./utils/FileBlob");
		const blob = await FileBlob.create(this.uri);
		this.totalFileSize = blob.size;
		const range = [this.chunk * HTTP_CHUNK_SIZE, (this.chunk + 1) * HTTP_CHUNK_SIZE];
		const buffer = await blob.slice(range[0], range[1]).arrayBuffer();
		this.appendBuffer(new Uint8Array(buffer));
		this.chunk += 1;
	}
}

interface Slice<T> {
	value: T;
	length: number;
}

/**
 * Sums the declared tensor shapes, and sanity-checks the result against the file size.
 *
 * Shapes are attacker-controlled, so the arithmetic alone can't be trusted: `MAX_TENSOR_DIM` bounds
 * each dimension, but a file can still declare many tensors whose dims are individually plausible
 * and jointly impossible. The physical invariant is that the weights have to actually be *in* the
 * file — even at 1 bit per parameter a file of N bytes cannot hold more than `N * 8` parameters —
 * so anything above that is malformed rather than merely large.
 *
 * `Number.isFinite` is deliberately not the check here: the counts these files produce (3.4e38,
 * 7.0e159) are all perfectly finite.
 */
function computeParameterCount(tensorInfos: GGUFTensorInfo[], fileSize: number | undefined): number {
	const parameterCount = tensorInfos
		.map(({ shape }) => shape.reduce((acc, val) => acc * Number(val), 1))
		.reduce((acc, val) => acc + val, 0);

	if (!Number.isFinite(parameterCount) || parameterCount < 0) {
		throw new Error(`Computed parameter count is not a valid number (${parameterCount})`);
	}

	// skipped when the size is unknown (e.g. a custom fetch that strips Content-Range) rather than
	// blocking the parse on a guess
	if (fileSize !== undefined) {
		const maxParameters = (fileSize * 8) / MIN_BITS_PER_PARAMETER;
		if (parameterCount > maxParameters) {
			throw new Error(
				`Declared tensor shapes imply ${parameterCount} parameters, which cannot fit in a ${fileSize}-byte file ` +
					`(at most ${maxParameters} at ${MIN_BITS_PER_PARAMETER} bit per parameter). The file is malformed.`,
			);
		}
	}

	return parameterCount;
}

/**
 * Note: A good article about binary data in JS: https://javascript.info/arraybuffer-binary-arrays
 */

function readVersionedSize(view: DataView, byteOffset: number, version: Version, littleEndian: boolean): Slice<bigint> {
	switch (version) {
		case 1: {
			const n = view.getUint32(byteOffset, littleEndian);
			return { value: BigInt(n), length: 4 };
		}
		case 2:
		case 3: {
			return { value: view.getBigUint64(byteOffset, littleEndian), length: 8 };
		}
	}
}

function readString(view: DataView, offset: number, version: Version, littleEndian: boolean): Slice<string> {
	const length = readVersionedSize(view, offset, version, littleEndian);
	if (length.value > MAX_STRING_LENGTH) {
		throw new Error(`String length ${length.value} exceeds maximum allowed (${MAX_STRING_LENGTH})`);
	}
	const off = length.length;
	const value = new TextDecoder().decode(view.buffer.slice(offset + off, offset + off + Number(length.value)));
	return { value, length: off + Number(length.value) };
}

function readMetadataValue(
	view: DataView,
	type: GGUFValueType,
	offset: number,
	version: Version,
	littleEndian: boolean,
	depth = 0,
): Slice<MetadataValue> {
	switch (type) {
		case GGUFValueType.UINT8:
			return { value: view.getUint8(offset), length: 1 };
		case GGUFValueType.INT8:
			return { value: view.getInt8(offset), length: 1 };
		case GGUFValueType.UINT16:
			return { value: view.getUint16(offset, littleEndian), length: 2 };
		case GGUFValueType.INT16:
			return { value: view.getInt16(offset, littleEndian), length: 2 };
		case GGUFValueType.UINT32:
			return { value: view.getUint32(offset, littleEndian), length: 4 };
		case GGUFValueType.INT32:
			return { value: view.getInt32(offset, littleEndian), length: 4 };
		case GGUFValueType.FLOAT32:
			return { value: view.getFloat32(offset, littleEndian), length: 4 };
		case GGUFValueType.BOOL:
			return { value: view.getUint8(offset) !== 0, length: 1 };
		case GGUFValueType.STRING:
			return readString(view, offset, version, littleEndian);
		case GGUFValueType.ARRAY: {
			if (depth >= MAX_ARRAY_RECURSION_DEPTH) {
				throw new Error(`Nested ARRAY depth ${depth} exceeds maximum allowed (${MAX_ARRAY_RECURSION_DEPTH})`);
			}
			const arrayType = view.getUint32(offset, littleEndian);
			if (!isGGUFValueType(arrayType)) {
				throw new Error(`Unsupported array element type: ${arrayType}`);
			}
			const arrayLength = readVersionedSize(view, offset + 4, version, littleEndian);
			if (arrayLength.value > MAX_METADATA_ARRAY_LENGTH) {
				throw new Error(
					`Metadata array length ${arrayLength.value} exceeds maximum allowed (${MAX_METADATA_ARRAY_LENGTH})`,
				);
			}
			let length = 4 + arrayLength.length;
			const arrayValues: MetadataValue[] = [];
			for (let i = 0; i < arrayLength.value; i++) {
				const metadataValue = readMetadataValue(view, arrayType, offset + length, version, littleEndian, depth + 1);
				arrayValues.push(metadataValue.value);
				length += metadataValue.length;
			}
			return { value: arrayValues, length };
		}
		case GGUFValueType.UINT64:
			return { value: view.getBigUint64(offset, littleEndian), length: 8 };
		case GGUFValueType.INT64:
			return { value: view.getBigInt64(offset, littleEndian), length: 8 };
		case GGUFValueType.FLOAT64:
			return { value: view.getFloat64(offset, littleEndian), length: 8 };
	}
}

export async function gguf(
	uri: string,
	params: {
		fetch?: typeof fetch;
		additionalFetchHeaders?: Record<string, string>;
		typedMetadata: true;
		allowLocalFile?: boolean;
		validate?: boolean;
	},
): Promise<GGUFParseOutput & { typedMetadata: GGUFTypedMetadata }>;
export async function gguf(
	uri: string,
	params: {
		fetch?: typeof fetch;
		additionalFetchHeaders?: Record<string, string>;
		typedMetadata: true;
		computeParametersCount: true;
		allowLocalFile?: boolean;
		validate?: boolean;
	},
): Promise<GGUFParseOutput & { parameterCount: number; typedMetadata: GGUFTypedMetadata }>;
export async function gguf(
	uri: string,
	params: {
		fetch?: typeof fetch;
		additionalFetchHeaders?: Record<string, string>;
		computeParametersCount: true;
		allowLocalFile?: boolean;
		validate?: boolean;
	},
): Promise<GGUFParseOutput & { parameterCount: number }>;
export async function gguf(
	uri: string,
	params?: {
		fetch?: typeof fetch;
		additionalFetchHeaders?: Record<string, string>;
		allowLocalFile?: boolean;
		validate?: boolean;
	},
): Promise<GGUFParseOutput>;
export async function gguf(
	uri: string,
	params?: {
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
		additionalFetchHeaders?: Record<string, string>;
		typedMetadata?: boolean;
		computeParametersCount?: boolean;
		allowLocalFile?: boolean;
		/**
		 * Validate structural integrity matching ggml/llama.cpp: reject duplicate keys or tensor names,
		 * NUL bytes in keys/names, non-power-of-two alignment, unknown tensor types, and invalid tensor offsets.
		 * @default false
		 */
		validate?: boolean;
	},
): Promise<GGUFParseOutput & { parameterCount?: number; typedMetadata?: GGUFTypedMetadata }> {
	let r: RangeView;
	if (isBackend) {
		/// On backend, we switch between remote/local file based on protocol
		if (uri.match(/^https?:\/\//)) {
			r = new RangeView(uri, params);
		} else if (params?.allowLocalFile) {
			r = new RangeViewLocalFile(uri, params);
		} else {
			throw new Error("Access to local file is not enabled, please set allowLocalFile to true");
		}
	} else {
		/// On frontend, we only allow using remote file
		if (params?.allowLocalFile) {
			throw new Error("allowLocalFile cannot be used on browser");
		}
		r = new RangeView(uri, params);
	}
	await r.fetchChunk();

	const checkBuffer = (buffer: Uint8Array, header: Uint8Array) => {
		for (let i = 0; i < header.length; i++) {
			if (header[i] !== buffer[i]) {
				return false;
			}
		}
		return true;
	};

	if (!checkBuffer(new Uint8Array(r.view.buffer.slice(0, 4)), GGUF_MAGIC_NUMBER)) {
		throw new Error("not a valid gguf file: not starting with GGUF magic number");
	}

	const [littleEndian, version] = (() => {
		/// https://github.com/ggerganov/llama.cpp/issues/3957
		/// Assume this code is always running on little-endian
		/// but wants to be able to parse both endianness
		const version = r.view.getUint32(4, true);
		if (version & 65535) {
			return [true, version];
		} else {
			return [false, r.view.getUint32(4, false)];
		}
	})();

	if (!isVersion(version)) {
		throw new Error(`not a valid gguf file: unsupported version "${version}"`);
	}
	// initial offset after header
	let offset = 8;
	const tensorCount = readVersionedSize(r.view, offset, version, littleEndian);
	if (tensorCount.value > MAX_TENSOR_COUNT) {
		throw new Error(`Tensor count ${tensorCount.value} exceeds maximum allowed (${MAX_TENSOR_COUNT})`);
	}
	offset += tensorCount.length;
	const numKv = readVersionedSize(r.view, offset, version, littleEndian);
	if (numKv.value > MAX_KV_COUNT) {
		throw new Error(`KV metadata count ${numKv.value} exceeds maximum allowed (${MAX_KV_COUNT})`);
	}
	offset += numKv.length;
	const metadata: GGUFMetadata<{ strict: false }> = {
		version,
		tensor_count: tensorCount.value,
		kv_count: numKv.value,
	};

	let typedMetadata: GGUFTypedMetadata | undefined;
	if (params?.typedMetadata) {
		typedMetadata = {
			version: { value: version, type: GGUFValueType.UINT32 },
			tensor_count: {
				value: tensorCount.value,
				type: version === 1 ? GGUFValueType.UINT32 : GGUFValueType.UINT64,
			},
			kv_count: {
				value: numKv.value,
				type: version === 1 ? GGUFValueType.UINT32 : GGUFValueType.UINT64,
			},
		};
	}

	const validate = params?.validate ?? false;
	const seenKeys = validate ? new Set<string>() : undefined;
	let alignmentValueType: GGUFValueType | undefined;

	for (let i = 0; i < numKv.value; i++) {
		await r.fetchChunkIfNeeded(offset);

		// read key
		const keyResult = readString(r.view, offset, version, littleEndian);
		offset += keyResult.length;
		if (seenKeys) {
			if (keyResult.value.length === 0) {
				throw new Error(`Metadata key at index ${i} is empty`);
			}
			if (keyResult.value.includes("\0")) {
				throw new Error(`Metadata key at index ${i} contains a NUL byte`);
			}
			if (seenKeys.has(keyResult.value)) {
				throw new Error(`Duplicate metadata key "${keyResult.value}"`);
			}
			seenKeys.add(keyResult.value);
		}

		// read value type
		const valueType = r.view.getUint32(offset, littleEndian);
		offset += 4;

		if (!isGGUFValueType(valueType)) {
			throw new Error("Unsupported metadata type: " + valueType);
		}
		if (validate && keyResult.value === "general.alignment") {
			alignmentValueType = valueType;
		}

		let valueResult: ReturnType<typeof readMetadataValue> | undefined;
		let fetchCount = 0;
		while (!valueResult) {
			try {
				// read value
				valueResult = readMetadataValue(r.view, valueType, offset, version, littleEndian);
			} catch (err) {
				if (err instanceof RangeError) {
					if (++fetchCount > MAX_CHUNK_FETCHES_PER_VALUE) {
						throw new Error(
							`Exceeded maximum chunk fetches (${MAX_CHUNK_FETCHES_PER_VALUE}) while reading metadata value`,
						);
					}
					await r.fetchChunk();
				} else {
					throw err;
				}
			}
		}
		offset += valueResult.length;
		metadata[keyResult.value] = valueResult.value;
		if (typedMetadata) {
			const typedEntry: {
				value: MetadataValue;
				type: GGUFValueType;
				subType?: GGUFValueType;
			} = {
				value: valueResult.value,
				type: valueType,
			};

			// For arrays, read the subType (element type)
			if (valueType === GGUFValueType.ARRAY) {
				// Array type is stored at the beginning of the value data
				// We need to read it from the original offset (before reading the value)
				const arrayTypeOffset = offset - valueResult.length;
				const arraySubType = r.view.getUint32(arrayTypeOffset, littleEndian);
				if (isGGUFValueType(arraySubType)) {
					typedEntry.subType = arraySubType;
				}
			}

			typedMetadata[keyResult.value] = typedEntry;
		}
	}

	const tensorInfoStartOffset = offset;
	const tensorInfos: GGUFTensorInfo[] = [];
	const seenTensorNames = validate ? new Set<string>() : undefined;

	for (let i = 0; i < tensorCount.value; i++) {
		await r.fetchChunkIfNeeded(offset);

		// read tensor name
		const keyResult = readString(r.view, offset, version, littleEndian);
		offset += keyResult.length;
		if (seenTensorNames) {
			if (keyResult.value.includes("\0")) {
				throw new Error(`Tensor name at index ${i} contains a NUL byte`);
			}
			if (seenTensorNames.has(keyResult.value)) {
				throw new Error(`Duplicate tensor name "${keyResult.value}"`);
			}
			seenTensorNames.add(keyResult.value);
		}

		const nDims = r.view.getUint32(offset, littleEndian);
		if (nDims > MAX_TENSOR_NDIMS) {
			throw new Error(`Tensor n_dims ${nDims} exceeds maximum allowed (${MAX_TENSOR_NDIMS})`);
		}
		offset += 4;

		const shape: bigint[] = [];
		for (let dim = 0; dim < nDims; dim++) {
			const shapeDim = readVersionedSize(r.view, offset, version, littleEndian);
			if (shapeDim.value > BigInt(MAX_TENSOR_DIM)) {
				throw new Error(
					`Tensor "${keyResult.value}" dimension ${dim} is ${shapeDim.value}, which exceeds the maximum allowed (${MAX_TENSOR_DIM})`,
				);
			}
			shape.push(shapeDim.value);
			offset += shapeDim.length;
		}

		const type = r.view.getUint32(offset, littleEndian);
		offset += 4;
		const tensorOffset = r.view.getBigUint64(offset, littleEndian);
		offset += 8;

		tensorInfos.push({
			name: keyResult.value,
			n_dims: nDims,
			shape,
			dtype: type,
			offset: tensorOffset,
		});
	}

	// calculate absolute offset of tensor data
	const rawAlignment = metadata["general.alignment"] ?? GGUF_DEFAULT_ALIGNMENT;
	if (validate && alignmentValueType !== undefined && alignmentValueType !== GGUFValueType.UINT32) {
		throw new Error(
			`general.alignment must be of type UINT32, got ${GGUFValueType[alignmentValueType] ?? alignmentValueType}`,
		);
	}
	if (typeof rawAlignment === "bigint" && rawAlignment > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new Error(`general.alignment value ${rawAlignment} exceeds safe integer range`);
	}
	const alignment = Number(rawAlignment);
	if (alignment <= 0 || !Number.isInteger(alignment)) {
		throw new Error(`general.alignment must be a positive integer, got ${rawAlignment}`);
	}
	const bigAlignment = BigInt(alignment);
	if (validate && (bigAlignment & (bigAlignment - BigInt(1))) !== BigInt(0)) {
		throw new Error(`general.alignment ${alignment} is not a power of 2`);
	}
	const tensorInfoEndBeforePadOffset = offset;
	const tensorDataOffset = validate
		? padToAlignment(BigInt(offset), bigAlignment)
		: BigInt(GGML_PAD(offset, alignment));
	if (validate) {
		validateTensorStructure(
			tensorInfos,
			bigAlignment,
			BigInt(tensorInfoEndBeforePadOffset),
			tensorDataOffset,
			r.fileSize,
		);
	}

	const baseResult = {
		metadata,
		tensorInfos,
		tensorDataOffset,
		littleEndian,
		tensorInfoByteRange: [tensorInfoStartOffset, tensorInfoEndBeforePadOffset] as [number, number],
	};

	if (params?.computeParametersCount) {
		const parameterCount = computeParameterCount(tensorInfos, r.fileSize);

		if (params?.typedMetadata) {
			return {
				...baseResult,
				parameterCount,
				typedMetadata: typedMetadata as GGUFTypedMetadata,
			} as GGUFParseOutput & {
				parameterCount: number;
				typedMetadata: GGUFTypedMetadata;
			};
		}
		return { ...baseResult, parameterCount } as GGUFParseOutput & { parameterCount: number };
	} else if (params?.typedMetadata) {
		return { ...baseResult, typedMetadata: typedMetadata as GGUFTypedMetadata } as GGUFParseOutput & {
			typedMetadata: GGUFTypedMetadata;
		};
	} else {
		return baseResult as GGUFParseOutput;
	}
}

/**
 * Helper functions for serializing GGUF data to binary format
 */

function createTypedBuffer(byteLength: number, setFn: (view: DataView) => void): Uint8Array {
	const buffer = new ArrayBuffer(byteLength);
	setFn(new DataView(buffer));
	return new Uint8Array(buffer);
}

function writeVersionedSize(version: Version, value: bigint, littleEndian: boolean): Uint8Array {
	if (version === 1) {
		return createTypedBuffer(4, (view) => view.setUint32(0, Number(value), littleEndian));
	}
	return createTypedBuffer(8, (view) => view.setBigUint64(0, value, littleEndian));
}

function writeString(value: string, version: Version, littleEndian: boolean): Uint8Array {
	const stringBytes = new TextEncoder().encode(value);
	const lengthBytes = writeVersionedSize(version, BigInt(stringBytes.length), littleEndian);

	const result = new Uint8Array(lengthBytes.length + stringBytes.length);
	result.set(lengthBytes, 0);
	result.set(stringBytes, lengthBytes.length);
	return result;
}

function writeMetadataValue(
	value: MetadataValue,
	type: GGUFValueType,
	version: Version,
	littleEndian: boolean,
	subType?: GGUFValueType,
): Uint8Array {
	switch (type) {
		case GGUFValueType.UINT8:
			return createTypedBuffer(1, (view) => view.setUint8(0, value as number));
		case GGUFValueType.INT8:
			return createTypedBuffer(1, (view) => view.setInt8(0, value as number));
		case GGUFValueType.UINT16:
			return createTypedBuffer(2, (view) => view.setUint16(0, value as number, littleEndian));
		case GGUFValueType.INT16:
			return createTypedBuffer(2, (view) => view.setInt16(0, value as number, littleEndian));
		case GGUFValueType.UINT32:
			return createTypedBuffer(4, (view) => view.setUint32(0, value as number, littleEndian));
		case GGUFValueType.INT32:
			return createTypedBuffer(4, (view) => view.setInt32(0, value as number, littleEndian));
		case GGUFValueType.FLOAT32:
			return createTypedBuffer(4, (view) => view.setFloat32(0, value as number, littleEndian));
		case GGUFValueType.BOOL:
			return createTypedBuffer(1, (view) => view.setUint8(0, value ? 1 : 0));
		case GGUFValueType.STRING:
			return writeString(value as string, version, littleEndian);
		case GGUFValueType.ARRAY: {
			if (!subType) {
				throw new Error("Array type requires subType to be specified");
			}
			const arrayValue = value as MetadataValue[];

			// Write array type (4 bytes), then length, then elements
			const arrayTypeBytes = createTypedBuffer(4, (view) => view.setUint32(0, subType, littleEndian));
			const lengthBytes = writeVersionedSize(version, BigInt(arrayValue.length), littleEndian);
			const elementBytes = arrayValue.map((element) => writeMetadataValue(element, subType, version, littleEndian));

			const totalLength =
				arrayTypeBytes.length + lengthBytes.length + elementBytes.reduce((sum, bytes) => sum + bytes.length, 0);
			const result = new Uint8Array(totalLength);
			let offset = 0;

			result.set(arrayTypeBytes, offset);
			offset += arrayTypeBytes.length;
			result.set(lengthBytes, offset);
			offset += lengthBytes.length;

			for (const bytes of elementBytes) {
				result.set(bytes, offset);
				offset += bytes.length;
			}

			return result;
		}
		case GGUFValueType.UINT64:
			return createTypedBuffer(8, (view) => view.setBigUint64(0, value as bigint, littleEndian));
		case GGUFValueType.INT64:
			return createTypedBuffer(8, (view) => view.setBigInt64(0, value as bigint, littleEndian));
		case GGUFValueType.FLOAT64:
			return createTypedBuffer(8, (view) => view.setFloat64(0, value as number, littleEndian));
		default:
			throw new Error(`Unsupported value type: ${type}`);
	}
}

/**
 * Serialize GGUF header including metadata and alignment.
 *
 * @param typedMetadata - The typed metadata to serialize
 * @param options - Serialization options
 * @returns A Uint8Array containing the GGUF header with proper alignment
 */
export function serializeGgufMetadata(
	typedMetadata: GGUFTypedMetadata,
	options: {
		/**
		 * Whether to use little endian byte order
		 * @default true
		 */
		littleEndian?: boolean;
		/**
		 * Alignment for tensor data
		 * @default GGUF_DEFAULT_ALIGNMENT (32)
		 */
		alignment?: number;
	} = {},
): Uint8Array {
	const littleEndian = options.littleEndian ?? true;
	const alignment = options.alignment ?? GGUF_DEFAULT_ALIGNMENT;
	const version = typedMetadata.version.value;

	// Start with GGUF magic number: "GGUF"

	// Write version (4 bytes, UINT32)
	const versionBytes = createTypedBuffer(4, (view) => view.setUint32(0, version, littleEndian));

	// Write tensor count
	const tensorCountBytes = writeVersionedSize(version, typedMetadata.tensor_count.value, littleEndian);

	// Count key-value pairs (excluding the built-in fields: version, tensor_count, kv_count)
	const kvEntries = Object.entries(typedMetadata).filter(
		([key]) => !["version", "tensor_count", "kv_count"].includes(key),
	);
	const kvCount = BigInt(kvEntries.length);

	// Write kv count
	const kvCountBytes = writeVersionedSize(version, kvCount, littleEndian);

	// Write all key-value pairs
	const kvBytes: Uint8Array[] = [];

	for (const [key, entry] of kvEntries) {
		// Write key (string)
		const keyBytes = writeString(key, version, littleEndian);
		kvBytes.push(keyBytes);

		// Write value type (4 bytes, UINT32)
		kvBytes.push(createTypedBuffer(4, (view) => view.setUint32(0, entry.type, littleEndian)));

		// Write value
		if (entry.value === undefined) {
			throw new Error(`Value for key "${key}" is undefined`);
		}
		const valueBytes = writeMetadataValue(
			entry.value,
			entry.type,
			version,
			littleEndian,
			"subType" in entry ? entry.subType : undefined,
		);
		kvBytes.push(valueBytes);
	}

	// Calculate total size before alignment
	const preAlignmentSize =
		GGUF_MAGIC_NUMBER.length +
		versionBytes.length +
		tensorCountBytes.length +
		kvCountBytes.length +
		kvBytes.reduce((sum, bytes) => sum + bytes.length, 0);

	// Calculate aligned size
	const alignedSize = GGML_PAD(preAlignmentSize, alignment);

	// Create result array with padding
	const result = new Uint8Array(alignedSize);
	let offset = 0;

	// Magic number
	result.set(GGUF_MAGIC_NUMBER, offset);
	offset += GGUF_MAGIC_NUMBER.length;

	// Version
	result.set(versionBytes, offset);
	offset += versionBytes.length;

	// Tensor count
	result.set(tensorCountBytes, offset);
	offset += tensorCountBytes.length;

	// KV count
	result.set(kvCountBytes, offset);
	offset += kvCountBytes.length;

	// All key-value pairs
	for (const bytes of kvBytes) {
		result.set(bytes, offset);
		offset += bytes.length;
	}

	// Padding bytes (zeros) are already initialized in the Uint8Array
	return result;
}

/**
 * Reconstructs a complete GGUF header by combining updated metadata with original tensor info.
 * This function handles the entire process of serializing new metadata, extracting original tensor info,
 * and properly padding the final header for alignment.
 *
 * @param originalFileBlob - The original GGUF file blob
 * @param updatedMetadata - The updated typed metadata
 * @param options - Reconstruction options
 * @returns Promise resolving to the new header blob ready for file editing
 */
export async function buildGgufHeader(
	originalFileBlob: Blob,
	updatedMetadata: GGUFTypedMetadata,
	options: {
		/** Whether to use little endian byte order */
		littleEndian: boolean;
		/** Tensor info byte range [start, endBeforePad] from parsing */
		tensorInfoByteRange: [number, number];
		/** Alignment for tensor data (default: GGUF_DEFAULT_ALIGNMENT (32)) */
		alignment?: number;
	},
): Promise<Blob> {
	const alignment = options.alignment ?? GGUF_DEFAULT_ALIGNMENT;
	const version = updatedMetadata.version.value;

	// Serialize the new metadata
	const newHeaderBytes = serializeGgufMetadata(updatedMetadata, {
		littleEndian: options.littleEndian,
		alignment,
	});

	// Calculate KV end offset by parsing the serialized header
	const view = new DataView(newHeaderBytes.buffer, newHeaderBytes.byteOffset, newHeaderBytes.byteLength);
	let offset = 8; // magic+version
	const tensorCount = readVersionedSize(view, offset, version, options.littleEndian);
	offset += tensorCount.length;
	const kvCount = readVersionedSize(view, offset, version, options.littleEndian);
	offset += kvCount.length;
	for (let i = BigInt(0); i < kvCount.value; i++) {
		const key = readString(view, offset, version, options.littleEndian);
		offset += key.length;
		const valueType = view.getUint32(offset, options.littleEndian);
		offset += 4;
		const value = readMetadataValue(view, valueType, offset, version, options.littleEndian);
		offset += value.length;
	}
	const kvEndOffset = offset;

	// Extract original tensor info section
	const [tensorInfoStartOffset, tensorInfoEndBeforePadOffset] = options.tensorInfoByteRange;
	const originalTensorInfoBlob = originalFileBlob.slice(tensorInfoStartOffset, tensorInfoEndBeforePadOffset);

	// For streaming blobs (WebBlob/XetBlob), we need to await the arrayBuffer() to get the actual data
	// This ensures the tensor info is properly extracted before combining with the new header
	const tensorInfoData = await originalTensorInfoBlob.arrayBuffer();
	const tensorInfoBlob = new Blob([tensorInfoData], { type: "application/octet-stream" });

	// Calculate final header with proper padding
	const prePadLenNew = kvEndOffset + (tensorInfoEndBeforePadOffset - tensorInfoStartOffset);
	const targetTensorDataOffset = GGML_PAD(prePadLenNew, alignment);
	const padLen = targetTensorDataOffset - prePadLenNew;

	// Reconstruct final header
	return new Blob([newHeaderBytes.slice(0, kvEndOffset), tensorInfoBlob, new Uint8Array(padLen)], {
		type: "application/octet-stream",
	});
}

export async function ggufAllShards(
	url: string,
	params?: {
		/**
		 * Custom fetch function to use instead of the default one, for example to use a proxy or edit headers.
		 */
		fetch?: typeof fetch;
		additionalFetchHeaders?: Record<string, string>;
		parallelDownloads?: number;
		allowLocalFile?: boolean;
		validate?: boolean;
	},
): Promise<{
	shards: GGUFParseOutput[];
	parameterCount: number;
	urls: string[];
}> {
	const parallelDownloads = params?.parallelDownloads ?? PARALLEL_DOWNLOADS;
	if (parallelDownloads < 1) {
		throw new TypeError("parallelDownloads must be greater than 0");
	}
	const ggufShardFileInfo = parseGgufShardFilename(url);
	if (ggufShardFileInfo) {
		const total = parseInt(ggufShardFileInfo.total);
		const prefix = ggufShardFileInfo.prefix;

		const urls: string[] = [];
		for (let shardIdx = 1; shardIdx <= total; shardIdx++) {
			urls.push(`${prefix}-${shardIdx.toString().padStart(5, "0")}-of-${total.toString().padStart(5, "0")}.gguf`);
		}

		const shards = await promisesQueue(
			urls.map((shardUrl) => () => gguf(shardUrl, { ...params, computeParametersCount: true })),
			parallelDownloads,
		);
		return {
			shards,
			parameterCount: shards.map(({ parameterCount }) => parameterCount).reduce((acc, val) => acc + val, 0),
			urls,
		};
	} else {
		const { metadata, tensorInfos, tensorDataOffset, littleEndian, parameterCount, tensorInfoByteRange } = await gguf(
			url,
			{
				...params,
				computeParametersCount: true,
			},
		);
		return {
			shards: [{ metadata, tensorInfos, tensorDataOffset, littleEndian, tensorInfoByteRange }],
			parameterCount,
			urls: [url],
		};
	}
}
