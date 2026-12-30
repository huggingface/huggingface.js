import { assert, expect, it, describe } from "vitest";
import {
	parseSafetensorsMetadata,
	parseSafetensorsShardFilename,
	globMatch,
	isQuantizedTensor,
	matchesCompressedTensorsTarget,
	computeNumOfParamsByDtypeSingleFile,
	computeParameterCountByComponent,
	findComponentTensors,
	getQuantizationMultiplier,
	validateTensorEntry,
	parseTotalParameters,
	assertSafeShardFilename,
	encodeShardFilename,
	SafetensorParseError,
} from "./parse-safetensors-metadata";
import type { Dtype, MlxQuantizationConfig, TensorInfo, SafetensorsFileHeader } from "./parse-safetensors-metadata";
import { sum } from "../utils/sum";

describe("parseSafetensorsMetadata", () => {
	/**
	 * Builds the bytes of a minimal safetensors file from a JSON header plus a data buffer,
	 * and a fetch that serves it (including the `Range: bytes=0-0` probe `WebBlob.create`
	 * uses to learn the file size).
	 */
	const fetchForFile = (
		header: Record<string, unknown>,
		dataBytes = 0,
		config?: Record<string, unknown>,
		declaredHeaderLength?: number,
	): typeof fetch => {
		const headerBytes = new TextEncoder().encode(JSON.stringify(header));
		const file = new Uint8Array(8 + headerBytes.length + dataBytes);
		new DataView(file.buffer).setBigUint64(0, BigInt(declaredHeaderLength ?? headerBytes.length), true);
		file.set(headerBytes, 8);
		const configFile = config ? new TextEncoder().encode(JSON.stringify(config)) : undefined;
		return (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const resource = url.endsWith(".safetensors") ? file : url.endsWith("config.json") ? configFile : undefined;
			if (!resource) {
				// The sharded index, existence probes... — `downloadFile` treats a 404 as "not
				// found" only when the Hub's X-Error-Code says so.
				return new Response(null, { status: 404, headers: { "X-Error-Code": "EntryNotFound" } });
			}
			const range = new Headers(init?.headers).get("range");
			if (range?.startsWith("bytes=")) {
				const [start, endRaw] = range.slice("bytes=".length).split("-");
				const startByte = Number(start);
				if (startByte >= resource.length) {
					return new Response(null, { status: 416 });
				}
				const endByte = endRaw === "" ? resource.length - 1 : Math.min(Number(endRaw), resource.length - 1);
				return new Response(resource.slice(startByte, endByte + 1), {
					status: 206,
					headers: {
						"content-range": `bytes ${startByte}-${endByte}/${resource.length}`,
						etag: '"hermetic-test-file"',
					},
				});
			}
			return new Response(resource, { status: 200, headers: { etag: '"hermetic-test-file"' } });
		}) as typeof fetch;
	};

	it("fetch info for single-file (with the default conventional filename)", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "google-bert/bert-base-uncased",
			computeParametersCount: true,
			revision: "86b5e0934494bd15c9632b12f734a8a67f723594",
		});

		assert(!parse.sharded);
		assert.deepStrictEqual(parse.header.__metadata__, { format: "pt" });

		// Example of one tensor (the header contains many tensors)

		assert.deepStrictEqual(parse.header["bert.embeddings.LayerNorm.beta"], {
			dtype: "F32",
			shape: [768],
			data_offsets: [0, 3072],
		});

		assert.deepStrictEqual(parse.parameterCount, { F32: 110_106_428 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 110_106_428);
		// total params = 110m

		assert.deepStrictEqual(parse.filepaths, ["model.safetensors"]);
	});

	it("fetch info for sharded (with the default conventional filename)", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "bigscience/bloom",
			computeParametersCount: true,
			revision: "053d9cd9fbe814e091294f67fcfedb3397b954bb",
		});

		assert(parse.sharded);

		assert.strictEqual(Object.keys(parse.headers).length, 72);
		// This model has 72 shards!

		// Example of one tensor inside one file

		assert.deepStrictEqual(parse.headers["model_00012-of-00072.safetensors"]["h.10.input_layernorm.weight"], {
			dtype: "BF16",
			shape: [14336],
			data_offsets: [3288649728, 3288678400],
		});

		assert.deepStrictEqual(parse.parameterCount, { BF16: 176_247_271_424 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 176_247_271_424);
		// total params = 176B

		assert.strictEqual(parse.filepaths[0], "model.safetensors.index.json");
		assert.strictEqual(parse.filepaths.length, 73); // 1 index + 72 shards
		assert.ok(parse.filepaths.includes("model_00012-of-00072.safetensors"));
	});

	it("fetches every shard header of a sharded model on main in one request", async () => {
		const urls: string[] = [];
		const parse = await parseSafetensorsMetadata({
			repo: "HuggingFaceH4/zephyr-7b-beta",
			computeParametersCount: true,
			fetch: async (url, init) => {
				urls.push(String(url));
				return fetch(url, init);
			},
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 8);
		assert.deepStrictEqual(parse.parameterCount, { BF16: 7_241_732_096 });
		assert(parse.index.weight_map);
		assert.ok(Object.values(parse.index.weight_map).every((filename) => filename in parse.headers));
		assert.ok(urls.some((url) => url.includes("/safetensors-metadata/model.safetensors.index.json")));
		assert.ok(!urls.some((url) => /model-\d+-of-\d+\.safetensors/.test(url)));
	});

	it("falls back to fetching each shard header when the one-request response fails the header checks", async () => {
		const urls: string[] = [];
		const parse = await parseSafetensorsMetadata({
			repo: "HuggingFaceH4/zephyr-7b-beta",
			computeParametersCount: true,
			fetch: async (url, init) => {
				urls.push(String(url));
				if (String(url).includes("/safetensors-metadata/")) {
					const header = { "lm_head.weight": { dtype: "BF16", shape: [1e300], data_offsets: [0, 2] } };
					return new Response(JSON.stringify({ index: {}, headers: { "model-00001-of-00008.safetensors": header } }));
				}
				return fetch(url, init);
			},
		});

		assert(parse.sharded);
		assert.deepStrictEqual(parse.parameterCount, { BF16: 7_241_732_096 });
		assert.ok(urls.some((url) => /model-\d+-of-\d+\.safetensors/.test(url)));
	});

	it("never requests the one-request endpoint when it's disabled", async () => {
		const urls: string[] = [];
		const parse = await parseSafetensorsMetadata({
			repo: "HuggingFaceH4/zephyr-7b-beta",
			computeParametersCount: true,
			useSafetensorsMetadataEndpoint: false,
			fetch: async (url, init) => {
				urls.push(String(url));
				return fetch(url, init);
			},
		});

		assert(parse.sharded);
		assert.deepStrictEqual(parse.parameterCount, { BF16: 7_241_732_096 });
		assert.ok(!urls.some((url) => url.includes("/safetensors-metadata/")));
	});

	it("fetch info for single-file with multiple dtypes", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "roberta-base",
			computeParametersCount: true,
			revision: "e2da8e2f811d1448a5b465c236feacd80ffbac7b",
		});

		assert(!parse.sharded);

		assert.deepStrictEqual(parse.parameterCount, { F32: 124_697_433, I64: 514 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 124_697_947);
		// total params = 124m
	});

	it("fetch info for single-file with file path", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "CompVis/stable-diffusion-v1-4",
			computeParametersCount: true,
			path: "unet/diffusion_pytorch_model.safetensors",
			revision: "133a221b8aa7292a167afc5127cb63fb5005638b",
		});

		assert(!parse.sharded);
		assert.deepStrictEqual(parse.header.__metadata__, { format: "pt" });

		// Example of one tensor (the header contains many tensors)

		assert.deepStrictEqual(parse.header["up_blocks.3.resnets.0.norm2.bias"], {
			dtype: "F32",
			shape: [320],
			data_offsets: [3_409_382_416, 3_409_383_696],
		});

		assert.deepStrictEqual(parse.parameterCount, { F32: 859_520_964 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 859_520_964);

		assert.deepStrictEqual(parse.filepaths, ["unet/diffusion_pytorch_model.safetensors"]);
	});

	it("resolves diffusers weights from the unet/ subfolder via the library hint (no path given)", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "CompVis/stable-diffusion-v1-4",
			computeParametersCount: true,
			library: "diffusers",
			revision: "133a221b8aa7292a167afc5127cb63fb5005638b",
		});

		assert(!parse.sharded);
		assert.deepStrictEqual(parse.filepaths, ["unet/diffusion_pytorch_model.safetensors"]);
		assert.deepStrictEqual(parse.parameterCount, { F32: 859_520_964 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 859_520_964);
	});

	it("resolves sharded diffusers weights from the transformer/ subfolder via the library hint", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "Qwen/Qwen-Image",
			computeParametersCount: true,
			library: "diffusers",
			revision: "75e0b4be04f60ec59a75f475837eced720f823b6",
		});

		assert(parse.sharded);
		assert.strictEqual(parse.filepaths[0], "transformer/diffusion_pytorch_model.safetensors.index.json");
		assert.ok(parse.filepaths.includes("transformer/diffusion_pytorch_model-00001-of-00009.safetensors"));
		assert.strictEqual(parse.filepaths.length, 10); // 1 index + 9 shards
		// Qwen-Image's diffusion transformer is ~20.4B params
		assert.deepStrictEqual(parse.parameterCount, { BF16: 20_430_401_088 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 20_430_401_088);
	});

	it("fetch info for sharded with file path", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "Alignment-Lab-AI/ALAI-gemma-7b",
			computeParametersCount: true,
			path: "7b/1/model.safetensors.index.json",
			revision: "37e307261fe97bbf8b2463d61dbdd1a10daa264c",
		});

		assert(parse.sharded);

		assert.strictEqual(Object.keys(parse.headers).length, 4);

		assert.deepStrictEqual(parse.headers["model-00004-of-00004.safetensors"]["model.layers.24.mlp.up_proj.weight"], {
			dtype: "BF16",
			shape: [24576, 3072],
			data_offsets: [301996032, 452990976],
		});

		assert.deepStrictEqual(parse.parameterCount, { BF16: 8_537_680_896 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 8_537_680_896);

		assert.strictEqual(parse.filepaths[0], "7b/1/model.safetensors.index.json");
		assert.strictEqual(parse.filepaths.length, 5); // 1 index + 4 shards
		assert.ok(parse.filepaths.includes("7b/1/model-00001-of-00004.safetensors"));
		assert.ok(parse.filepaths.includes("7b/1/model-00004-of-00004.safetensors"));
	});

	it("fetch info for sharded, but get param count directly from metadata", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "hf-internal-testing/sharded-model-metadata-num-parameters",
			computeParametersCount: true,
			revision: "999395eb3db277f3d7a0393402b02486ca91cef8",
		});

		assert(parse.sharded);
		assert.deepStrictEqual(parse.parameterTotal, 109_482_240);
		// total params = 109M
	});

	it("fetch info for single-file, but get param count directly from metadata", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "hf-internal-testing/single-file-model",
			computeParametersCount: true,
			revision: "75fcd3fed0285ac7f1092897ff2aefdf24bf872e",
		});

		assert(!parse.sharded);
		assert.deepStrictEqual(parse.parameterTotal, 109_482_240);
	});

	describe("malformed headers (crafted parameter counts)", () => {
		it("rejects absurd tensor dims (the 1.8e308-param single-file PoC shape)", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt" },
					"model.qmoe.experts": {
						dtype: "F4",
						shape: [4611686018427387904, 4611686018427387904, 4294967296],
						data_offsets: [0, 4],
					},
					"model.qmoe.router": { dtype: "F4", shape: [24, 1024, 962], data_offsets: [4, 8] },
				},
				8,
			);

			const err = await parseSafetensorsMetadata({
				repo: "some-user/fake-huge-model",
				computeParametersCount: true,
				fetch,
			}).catch((err: unknown) => err);

			assert(err instanceof SafetensorParseError);
			assert.strictEqual(err.name, "SafetensorParseError");
			assert.match(err.message, /exceeds the maximum allowed/);
		});

		it("rejects plausible dims whose data_offsets exceed the file size (the fake 16T shard shape)", async () => {
			// 673-byte shard claiming 10 tensors of [65536, 65536] F4 spanning 2GB each.
			const fetch = fetchForFile(
				Object.fromEntries([
					["__metadata__", { format: "pt" }],
					...Array.from({ length: 10 }, (_, i) => [
						`model.experts.${i}.w`,
						{ dtype: "F4", shape: [65536, 65536], data_offsets: [i * 2147483648, (i + 1) * 2147483648] },
					]),
				]),
				0,
			);

			await expect(
				parseSafetensorsMetadata({
					repo: "some-user/fake-16t-model",
					computeParametersCount: true,
					fetch,
				}),
			).rejects.toThrow(/exceeds the file size/);
		});

		it("reads a header larger than the speculative first read", async () => {
			const padding = "x".repeat(300_000);
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt", padding },
					weight: { dtype: "F32", shape: [10, 20], data_offsets: [0, 800] },
				},
				800,
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/large-header-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.strictEqual(parse.header.__metadata__?.padding, padding);
			assert.deepStrictEqual(parse.parameterCount, { F32: 200 });
		});

		it("rejects a header length pointing past the end of a small file", async () => {
			const fetch = fetchForFile(
				{ weight: { dtype: "F32", shape: [10, 20], data_offsets: [0, 800] } },
				800,
				undefined,
				10_000,
			);

			await expect(
				parseSafetensorsMetadata({
					repo: "some-user/truncated-header-model",
					fetch,
				}),
			).rejects.toThrow(SafetensorParseError);
		});

		it.each([0, 4])("rejects a %i-byte file, too short to hold the header length", async (size) => {
			const file = new Uint8Array(size);
			const fetch: typeof globalThis.fetch = async (input) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				if (!url.endsWith(".safetensors")) {
					return new Response(null, { status: 404, headers: { "X-Error-Code": "EntryNotFound" } });
				}
				// No byte range of an empty file is satisfiable: the Hub serves it whole, with a 200
				return new Response(file, {
					status: size ? 206 : 200,
					headers: {
						"content-range": size ? `bytes 0-${size - 1}/${size}` : "bytes */0",
						etag: '"hermetic-test-file"',
					},
				});
			};

			await expect(parseSafetensorsMetadata({ repo: "some-user/empty-shard-model", fetch })).rejects.toThrow(
				SafetensorParseError,
			);
		});

		it("caps a self-reported total_parameters above the computed count", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt", total_parameters: "999000000000" },
					weight: { dtype: "F32", shape: [10, 20], data_offsets: [0, 800] },
				},
				800,
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/inflated-metadata-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { F32: 200 });
			assert.strictEqual(parse.parameterTotal, 200);
		});

		it("keeps trusting a well-formed file and its metadata shortcut", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt", total_parameters: "200" },
					weight: { dtype: "F32", shape: [10, 20], data_offsets: [0, 800] },
				},
				800,
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/well-formed-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { F32: 200 });
			assert.strictEqual(parse.parameterTotal, 200);
		});

		it.each([
			{
				location: "quantization_config",
				config: { quantization_config: { quant_method: "fp8", expert_dtype: "fp4" } },
			},
			{
				location: "text_config.quantization_config",
				config: { text_config: { quantization_config: { quant_method: "fp8", expert_dtype: "fp4" } } },
			},
			{
				location: "the model config",
				config: { expert_dtype: "fp4", quantization_config: { quant_method: "fp8" } },
			},
			{
				location: "text_config",
				config: { text_config: { expert_dtype: "fp4", quantization_config: { quant_method: "fp8" } } },
			},
		])("reads expert_dtype from $location when counting packed weights", async ({ config }) => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt", total_parameters: "30" },
					"model.layers.0.mlp.experts.0.up_proj.weight": {
						dtype: "I8",
						shape: [2, 4],
						data_offsets: [0, 8],
					},
					"model.layers.0.self_attn.q_proj.weight": {
						dtype: "F8_E4M3",
						shape: [2, 4],
						data_offsets: [8, 16],
					},
					"model.layers.0.mlp.experts.0.up_proj.weight_scale_inv": {
						dtype: "F8_E8M0",
						shape: [1],
						data_offsets: [16, 17],
					},
					"model.engram.embedding.weight": { dtype: "I8", shape: [2, 2], data_offsets: [17, 21] },
					"model.norm.weight": { dtype: "BF16", shape: [2], data_offsets: [21, 25] },
				},
				25,
				config,
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/fp8-model-with-fp4-experts",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			// Only the packed experts expand: 8 bytes hold 16 FP4 parameters. The Engram
			// embedding and attention retain their original counts, and block scales are excluded.
			assert.deepStrictEqual(parse.parameterCount, { I8: 20, F8_E4M3: 8, BF16: 2 });
			assert.strictEqual(parse.parameterTotal, 30);
		});

		it("reads store_dtype from quantization_config when counting packed U8 experts", async () => {
			// MiMo-V2.6: `quant_method: "fp8"` for the dense layers, but the routed experts are
			// `store_dtype: "mxfp4"` — two weights per U8 byte, with U8 `weight_scale` blocks beside them.
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt", total_parameters: "30" },
					"model.layers.1.mlp.experts.0.gate_proj.weight": { dtype: "U8", shape: [2, 4], data_offsets: [0, 8] },
					"model.layers.1.mlp.experts.0.gate_proj.weight_scale": { dtype: "U8", shape: [2, 1], data_offsets: [8, 10] },
					"model.layers.0.mlp.gate_proj.weight": { dtype: "F8_E4M3", shape: [2, 4], data_offsets: [10, 18] },
					"model.layers.0.mlp.gate_proj.weight_scale_inv": { dtype: "F32", shape: [1], data_offsets: [18, 22] },
					"model.layers.1.self_attn.o_proj.weight": { dtype: "BF16", shape: [2, 2], data_offsets: [22, 30] },
					"model.layers.1.mlp.gate.e_score_correction_bias": { dtype: "F32", shape: [2], data_offsets: [30, 38] },
				},
				38,
				{
					quantization_config: {
						activation_scheme: "dynamic",
						fmt: "e4m3",
						mxfp4_block_size: 32,
						quant_method: "fp8",
						store_dtype: "mxfp4",
						weight_block_size: [128, 128],
					},
				},
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/fp8-model-with-mxfp4-experts",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			// Only the packed experts expand: 8 bytes hold 16 MXFP4 parameters. The dense fp8 layer and
			// attention keep their counts, the router bias is a real F32 parameter, and both kinds of
			// block scales are excluded.
			assert.deepStrictEqual(parse.parameterCount, { U8: 16, F8_E4M3: 8, BF16: 4, F32: 2 });
			assert.strictEqual(parse.parameterTotal, 30);
		});

		it("honors total_parameters for packed MLX weights without weakening the metadata cap", async () => {
			const quantization = { group_size: 64, bits: 8, mode: "affine" };
			const fetch = fetchForFile(
				{
					__metadata__: { format: "mlx", total_parameters: "210" },
					"quantized.weight": { dtype: "U32", shape: [10, 5], data_offsets: [0, 200] },
					"quantized.scales": { dtype: "BF16", shape: [10, 2], data_offsets: [200, 240] },
					"quantized.biases": { dtype: "BF16", shape: [10, 2], data_offsets: [240, 280] },
					"norm.weight": { dtype: "BF16", shape: [10], data_offsets: [280, 300] },
				},
				300,
				{ quantization, quantization_config: quantization },
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/packed-mlx-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			// 50 packed U32 containers hold 200 8-bit weights. Plural scales/biases are
			// quantization state; the BF16 norm remains a real parameter.
			assert.deepStrictEqual(parse.parameterCount, { U32: 200, BF16: 10 });
			assert.strictEqual(parse.parameterTotal, 210);
		});

		it("caps inflated total_parameters at the MLX-aware logical count", async () => {
			const quantization = { group_size: 64, bits: 8, mode: "affine" };
			const fetch = fetchForFile(
				{
					__metadata__: { format: "mlx", total_parameters: "999000000000" },
					"quantized.weight": { dtype: "U32", shape: [10, 5], data_offsets: [0, 200] },
					"quantized.scales": { dtype: "BF16", shape: [10, 2], data_offsets: [200, 240] },
					"quantized.biases": { dtype: "BF16", shape: [10, 2], data_offsets: [240, 280] },
					"norm.weight": { dtype: "BF16", shape: [10], data_offsets: [280, 300] },
				},
				300,
				{ quantization, quantization_config: quantization },
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/inflated-packed-mlx-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { U32: 200, BF16: 10 });
			assert.strictEqual(parse.parameterTotal, 210);
		});

		it("does not relabel another top-level quantizer as MLX", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt" },
					"quantized.qweight": { dtype: "I32", shape: [10], data_offsets: [0, 40] },
					"quantized.scales": { dtype: "F16", shape: [2], data_offsets: [40, 44] },
				},
				44,
				{
					quantization: { quant_method: "gptq", bits: 2, group_size: 64, mode: "affine" },
					quantization_config: { quant_method: "gptq", bits: 4 },
				},
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/gptq-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { I32: 80 });
		});

		it("accepts valid per-module MLX overrides when the top-level tuple is only a placeholder", async () => {
			const quantization = {
				group_size: 16,
				bits: 4,
				mode: "affine",
				nvfp4_layer: { group_size: 16, bits: 4, mode: "nvfp4" },
				affine_layer: { group_size: 64, bits: 8, mode: "affine" },
			};
			const fetch = fetchForFile(
				{
					__metadata__: { format: "mlx" },
					"nvfp4_layer.weight": { dtype: "U32", shape: [12], data_offsets: [0, 48] },
					"nvfp4_layer.scales": { dtype: "U8", shape: [3], data_offsets: [48, 51] },
					"affine_layer.weight": { dtype: "U32", shape: [24], data_offsets: [51, 147] },
					"affine_layer.scales": { dtype: "BF16", shape: [3], data_offsets: [147, 153] },
					"affine_layer.biases": { dtype: "BF16", shape: [3], data_offsets: [153, 159] },
				},
				159,
				{ quantization, quantization_config: quantization },
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/mixed-mlx-model",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { U32: 192 });
		});

		it("skips the offsets check (rather than guessing) when the file size is unknown", () => {
			// A custom fetch whose returned blob doesn't report a size leaves the total unknown;
			// validation must not block the parse on a guess in that case.
			expect(() =>
				validateTensorEntry(
					"model.safetensors",
					"model.experts.0.w",
					{ dtype: "F4", shape: [65536, 65536], data_offsets: [0, 2147483648] },
					undefined,
				),
			).not.toThrow();
		});

		it("parseTotalParameters only caps at the computed count", () => {
			// inflated -> capped; honest -> untouched; missing computed count -> taken as-is
			assert.strictEqual(parseTotalParameters("999000000000", 200), 200);
			assert.strictEqual(parseTotalParameters("200", 200), 200);
			assert.strictEqual(parseTotalParameters(150, 200), 150);
			assert.strictEqual(parseTotalParameters("999000000000", undefined), 999000000000);
			assert.strictEqual(parseTotalParameters("not-a-number", 200), undefined);
			assert.strictEqual(parseTotalParameters(undefined, 200), undefined);
		});
	});

	describe("conservative parameter estimates", () => {
		const tensor = (dtype: Dtype, ...shape: number[]): TensorInfo => ({ dtype, shape, data_offsets: [0, 0] });
		const parse = (header: SafetensorsFileHeader, config: Record<string, unknown>) =>
			parseSafetensorsMetadata({
				repo: "user/test",
				path: "model.safetensors",
				computeParametersCount: true,
				fetch: fetchForFile(header, 0, config),
			});
		const routing = { num_experts: 2, num_experts_per_tok: 1 };

		it.each([
			["weight", { quant_method: "quark", global_quant_config: { weight: { dtype: "fp4" } } }],
			[
				"weight",
				{ quant_method: "modelopt_mixed", quantized_layers: { "model.mlp.experts": { quant_algo: "NVFP4" } } },
			],
			["weight_packed", { quant_method: "mxfp8", moe_quant_algo: "NVFP4" }],
		] as const)("counts two FP4 values per byte for %s with %j", async (suffix, quantization_config) => {
			const { parameterCount, moe } = await parse(
				{
					[`model.mlp.experts.0.w1.${suffix}`]: tensor("U8", 4, 2),
					[`model.mlp.experts.1.w1.${suffix}`]: tensor("U8", 4, 2),
					"model.mlp.experts.1.w1.weight_scale": tensor("F32", 1),
					"model.engram_layer.lookup_table": tensor("I32", 3),
					"model.mlp.shared_experts.w1.weight": tensor("BF16", 5),
				},
				{ ...routing, hidden_size: 4, moe_intermediate_size: 4, quantization_config },
			);
			assert.deepStrictEqual(parameterCount, { U8: 32, I32: 3, BF16: 5 });
			assert.strictEqual(moe?.active, 24);
		});

		it.each([
			["modelopt", "model.k_proj.k_scale", "F32", true],
			["modelopt", "model.sk_proj.k_scale", "F32", false],
			["modelopt_mixed", "model.v_proj.v_scale", "F32", true],
			["modelopt_mixed", "model.w1_weight_amax", "BF16", false],
			["modelopt_mixed", "model.w1_weight_scale", "BF16", true],
			["fp8", "model.w1_weight_scale", "BF16", true],
			["fp8", "model.w1_weight_amax", "F32", false],
			["compressed-tensors", "model.experts.gate_up_proj_scale", "BF16", true],
			["compressed-tensors", "model.experts.other_down_proj_scale", "BF16", false],
			["compressed-tensors", "model.shared_experts.down_proj_scale", "BF16", false],
			["nvfp4", "model.scales_swizzled", "U8", true],
			["nvfp4", "model.scales_swizzled", "F32", false],
			["nvfp4", "model.other_scales_swizzled", "U8", false],
			["mxfp4", "model.down_proj_scale", "U8", true],
			["mxfp4", "model.down_proj_scale", "BF16", false],
		] as const)("checks %s auxiliary tensor boundaries for %s (%s)", (quant_method, name, dtype, skip) => {
			const counts = computeNumOfParamsByDtypeSingleFile({ [name]: tensor(dtype, 1) }, { quant_method });
			assert.strictEqual(counts[dtype] === undefined, skip);
		});

		it("keeps ModelOpt indices and excludes calibration state", async () => {
			const { parameterCount } = await parse(
				{
					"model.mlp.experts.w13_weight": tensor("U8", 2, 4, 2),
					"model.mlp.experts.w13_weight_amax": tensor("F32", 2),
					"model.mlp.experts.w13_weight_outer_scale_denominator": tensor("F32", 1),
					"model.k_proj.k_scale": tensor("F32", 1),
					"model.engram_layer.lookup_table": tensor("I32", 7),
				},
				{ quantization_config: { quant_method: "modelopt", quant_algo: "NVFP4" } },
			);
			assert.deepStrictEqual(parameterCount, { U8: 32, I32: 7 });
		});

		it("uses an unambiguous packed group for fused Hy experts and DFly projections", async () => {
			const quantization_config = {
				quant_method: "compressed-tensors",
				format: "mixed-precision",
				config_groups: {
					linear: { format: "float-quantized", weights: { num_bits: 8 } },
					experts: {
						format: "pack-quantized",
						weights: { num_bits: 4 },
						targets: ["re:.*experts\\.\\d+\\.down_proj$"],
					},
				},
			};
			const result = await parse(
				{
					"model.mlp.experts.down_proj_packed": tensor("I32", 2, 4, 1),
					"model.mlp.experts.down_proj_scale": tensor("BF16", 2, 4, 1),
					"model.dfly_layers.0.proj.weight_packed": tensor("I32", 4, 1),
					"model.mlp.gate.weight": tensor("BF16", 4),
				},
				{ ...routing, dfly_num_hidden_layers: 1, quantization_config },
			);
			assert.deepStrictEqual(result.parameterCount, { I32: 96, BF16: 4 });
			assert.deepStrictEqual(result.parameterCountByComponent, { dfly: 32 });
			assert.strictEqual(result.moe?.active, 36);
			const mixed = {
				...quantization_config,
				config_groups: {
					...quantization_config.config_groups,
					other: { format: "pack-quantized", weights: { num_bits: 2 } },
				},
			};
			for (const format of ["mixed-precision", "pack-quantized"]) {
				const ambiguous = await parse(
					{ "unknown.weight_packed": tensor("I32", 4, 1) },
					{ quantization_config: { ...mixed, format } },
				);
				assert.strictEqual(ambiguous.parameterCountUnreliable, true);
			}
		});

		it("resolves MLX relative overrides and switch_mlp routing under llm_config", async () => {
			const name = "language_model.model.layers.0.mlp.switch_mlp.down_proj";
			const result = await parse(
				{
					[name + ".weight"]: tensor("U32", 2, 4, 10),
					[name + ".scales"]: tensor("BF16", 2, 4, 1),
					[name + ".biases"]: tensor("BF16", 2, 4, 1),
				},
				{
					llm_config: routing,
					quantization: {
						bits: 4,
						group_size: 64,
						"model.layers.0.mlp.switch_mlp.down_proj": { bits: 5, group_size: 64 },
					},
				},
			);
			assert.deepStrictEqual(result.parameterCount, { U32: 512 });
			assert.strictEqual(result.moe?.active, 256);
		});

		const int8 = { format: "int-quantized", weights: { num_bits: 8 } };
		const pack4 = { format: "pack-quantized", weights: { num_bits: 4 } };
		const mixed = {
			quant_method: "compressed-tensors",
			format: "mixed-precision",
			config_groups: {
				dense: { ...int8, targets: ["model.dense"] },
				other: { format: "pack-quantized", targets: ["model.other"] },
			},
		};

		it.each([
			{
				quant_method: "compressed-tensors",
				format: int8.format,
				config_groups: { linear: { ...int8, targets: ["Linear"] } },
			},
			{
				quant_method: "compressed-tensors",
				format: int8.format,
				config_groups: { linear: { format: null, weights: { num_bits: 8 }, targets: ["Linear"] } },
			},
			{ quant_method: "compressed-tensors", format: "naive-quantized" },
			mixed,
			{ quant_method: "quark", global_quant_config: { weight: { dtype: "int8" } } },
			{ quant_method: "quark", global_quant_config: { weight: { dtype: "uint8" } } },
			{ quant_method: "modelopt", quant_algo: "INT8_SQ" },
			{ quant_method: "modelopt_mixed", quantized_layers: { "model.dense": { quant_algo: "INT8" } } },
			{ quant_method: "bitsandbytes", load_in_8bit: true },
		])("keeps INT8 counts and derived estimates for %j", async (quantization_config) => {
			const result = await parse(
				{
					"model.dense.weight": tensor("I8", 4, 4),
					"model.mlp.experts.down_proj.weight": tensor("BF16", 2, 4, 4),
					"mtp.head.weight": tensor("BF16", 4),
				},
				{ ...routing, mtp_num_hidden_layers: 1, quantization_config },
			);
			assert.deepStrictEqual(result.parameterCount, { I8: 16, BF16: 36 });
			assert.strictEqual(result.parameterCountUnreliable, undefined);
			assert.deepStrictEqual(result.parameterCountByComponent, { mtp: 4 });
			assert.strictEqual(result.moe?.active, 32);
		});

		it.each([
			["unknown.weight", "I8", mixed],
			["unknown.weight", "I8", { ...mixed, config_groups: { dense: mixed.config_groups.dense } }],
			["other.weight", "I8", mixed],
			["dense.weight_packed", "I8", mixed],
			["dense.weight_blocks", "I8", mixed],
			["dense.blocks", "U8", { quant_method: "modelopt", quant_algo: "INT8_SQ" }],
			["dense.packed", "I8", { quant_method: "bitsandbytes", load_in_8bit: true }],
			["dense.qweight", "U8", { quant_method: "unknown", bits: 8 }],
			["dense.q", "I8", { quant_method: "compressed-tensors", format: "int-quantized" }],
			["dense.weight", "I32", mixed],
			[
				"dense.weight",
				"I8",
				{
					quant_method: "compressed-tensors",
					format: "int-quantized",
					config_groups: { linear: { weights: { num_bits: 4 }, targets: ["Linear"] } },
				},
			],
			[
				"dense.weight",
				"I8",
				{
					quant_method: "compressed-tensors",
					format: "mixed-precision",
					config_groups: {
						all: { ...pack4, targets: ["re:.*"] },
						dense: { ...int8, targets: ["model.dense"] },
					},
				},
			],
			[
				"dense.weight",
				"I8",
				{
					quant_method: "compressed-tensors",
					format: "mixed-precision",
					config_groups: {
						dense: { ...int8, targets: ["model.dense"] },
						all: { ...pack4, targets: ["re:.*"] },
					},
				},
			],
			[
				"dense.weight_packed",
				"I32",
				{
					quant_method: "compressed-tensors",
					format: "mixed-precision",
					config_groups: {
						all: { ...pack4, targets: ["re:.*"] },
						dense: { format: "pack-quantized", weights: { num_bits: 2 }, targets: ["model.dense"] },
					},
				},
			],
			[
				"unknown.weight",
				"I8",
				{
					quant_method: "compressed-tensors",
					format: "pack-quantized",
					config_groups: {
						a: { ...pack4, targets: ["Linear"] },
						b: { ...int8, targets: ["model.other"] },
					},
				},
			],
		] as const)("keeps ambiguous %s (%s) flagged for %j", async (name, dtype, quantization_config) => {
			const result = await parse({ [`model.${name}`]: tensor(dtype, 4, 4) }, { quantization_config });
			assert.strictEqual(result.parameterCountUnreliable, true);
		});

		it("resolves mixed Quark layer overrides and flags conflicting ones", async () => {
			const mixedQuark = {
				quant_method: "quark",
				global_quant_config: { weight: { dtype: "int8" } },
				layer_quant_config: {
					"*experts*": { weight: { dtype: "fp4" } },
					"*self_attn*": { weight: { dtype: "fp8_e4m3" } },
				},
				layer_type_quant_config: { Embedding: { weight: { dtype: "fp8_e4m3" } } },
			};
			const resolved = await parse(
				{
					"model.dense.weight": tensor("I8", 4, 4),
					"model.self_attn.q_proj.weight": tensor("F8_E4M3", 4, 4),
					"model.mlp.experts.0.w1.weight": tensor("U8", 4, 2),
					"model.mlp.experts.1.w1.weight": tensor("U8", 4, 2),
				},
				{ ...routing, hidden_size: 4, moe_intermediate_size: 4, quantization_config: mixedQuark },
			);
			assert.deepStrictEqual(resolved.parameterCount, { I8: 16, F8_E4M3: 16, U8: 32 });
			assert.strictEqual(resolved.parameterCountUnreliable, undefined);
			assert.strictEqual(resolved.moe?.active, 48);

			const reversed = await parse(
				{
					"model.dense.weight": tensor("I8", 4, 4),
					"model.mlp.experts.0.w1.weight": tensor("U8", 4, 2),
				},
				{
					quantization_config: {
						quant_method: "quark",
						global_quant_config: { weight: { dtype: "fp4" } },
						layer_quant_config: { "model.dense": { weight: { dtype: "int8" } } },
					},
				},
			);
			assert.deepStrictEqual(reversed.parameterCount, { I8: 16, U8: 16 });
			assert.strictEqual(reversed.parameterCountUnreliable, undefined);

			const fp8OverrideOnInt = await parse(
				{ "model.self_attn.q_proj.weight": tensor("I8", 4, 4) },
				{ quantization_config: mixedQuark },
			);
			assert.strictEqual(fp8OverrideOnInt.parameterCountUnreliable, true);

			const conflictingGlobs = await parse(
				{ "model.mlp.down_proj.weight": tensor("U8", 4, 2) },
				{
					quantization_config: {
						quant_method: "quark",
						global_quant_config: { weight: { dtype: "fp4" } },
						layer_quant_config: {
							"*mlp*": { weight: { dtype: "fp4" } },
							"*down_proj": { weight: { dtype: "int8" } },
						},
					},
				},
			);
			assert.strictEqual(conflictingGlobs.parameterCountUnreliable, true);

			const conflictingLayerType = await parse(
				{ "model.dense.weight": tensor("I8", 4, 4) },
				{
					quantization_config: {
						quant_method: "quark",
						global_quant_config: { weight: { dtype: "int8" } },
						layer_type_quant_config: { Linear: { weight: { dtype: "fp4" } } },
					},
				},
			);
			assert.strictEqual(conflictingLayerType.parameterCountUnreliable, true);
		});

		it.each(["streams", "trellis", "tq_words", "weight_packed", "qweight", "weight"])(
			"flags unresolved %s packing and withholds derived estimates",
			async (suffix) => {
				const result = await parse(
					{
						[`model.proj.${suffix}`]: tensor("U8", 8),
						"model.mlp.experts.down_proj.weight": tensor("BF16", 2, 4, 4),
						"mtp.head.weight": tensor("BF16", 4),
					},
					{ ...routing, mtp_num_hidden_layers: 1, quantization_config: { quant_method: "unknown", bits: 4 } },
				);
				assert.deepStrictEqual(result.parameterCount, { U8: 8, BF16: 36 });
				assert.strictEqual(result.parameterCountUnreliable, true);
				assert.strictEqual(result.parameterCountByComponent, undefined);
				assert.strictEqual(result.moe, undefined);
			},
		);

		it.each(["mtp_module.heads.0", "layers.2.enorm", "layers.0.engram.embed", "ngram_embedding"])(
			"omits the MoE estimate when %s cannot be separated from the main model",
			async (part) => {
				const result = await parse(
					{
						"model.mlp.experts.down_proj.weight": tensor("BF16", 2, 4, 4),
						[`model.${part}.weight`]: tensor("BF16", 4),
					},
					routing,
				);
				assert.deepStrictEqual(result.parameterCount, { BF16: 36 });
				assert.strictEqual(result.parameterCountUnreliable, undefined);
				assert.strictEqual(result.moe, undefined);
			},
		);

		it("keeps an audio decoder's normalization in the always-active count", async () => {
			const result = await parse(
				{
					"model.mlp.experts.down_proj.weight": tensor("BF16", 2, 4, 4),
					"audio_decoder_mtp.layers.0.enorm.weight": tensor("BF16", 4),
				},
				routing,
			);
			assert.strictEqual(result.moe?.active, 20);
		});

		it("validates the logical sizes and expert axis of stacked projections", async () => {
			const analyze = (gate: TensorInfo) =>
				parse(
					{
						"model.mlp.experts.gate_up_proj": gate,
						"model.mlp.experts.down_proj": tensor("BF16", 2, 4, 3),
					},
					{ ...routing, hidden_size: 4, moe_intermediate_size: 3 },
				);
			assert.strictEqual((await analyze(tensor("BF16", 2, 6, 4))).moe?.active, 36);
			assert.strictEqual((await analyze(tensor("BF16", 2, 3, 4))).moe, undefined);
			assert.strictEqual((await analyze(tensor("BF16", 1, 6, 4))).moe, undefined);
		});

		it("omits a per-expert average for uneven experts even without configured dimensions", async () => {
			const result = await parse(
				{
					"model.mlp.experts.0.w1.weight": tensor("F32", 2, 4),
					"model.mlp.experts.1.w1.weight": tensor("F32", 2, 3),
				},
				routing,
			);
			assert.strictEqual(result.moe, undefined);
		});
	});

	describe("MoE active parameter counts", () => {
		it("uses logical counts for packed stacked experts and excludes quantization metadata", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt" },
					"model.embed_tokens.weight": { dtype: "BF16", shape: [10], data_offsets: [0, 0] },
					"model.layers.0.mlp.experts.down_proj.weight_packed": { dtype: "U8", shape: [4, 3], data_offsets: [0, 0] },
					"model.layers.0.mlp.experts.down_proj.weight_scale": { dtype: "U8", shape: [4, 100], data_offsets: [0, 0] },
				},
				0,
				{
					moe_k: 2,
					moe_num_experts: 4,
					moe_num_shared_experts: 1,
					quantization_config: {
						quant_method: "compressed-tensors",
						format: "pack-quantized",
						config_groups: { group_0: { weights: { num_bits: 4 } } },
					},
				},
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/synthetic-packed-moe",
				path: "model.safetensors",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { BF16: 10, U8: 24 });
			assert.deepStrictEqual(parse.moe, {
				numExperts: 4,
				topK: 2,
				perExpert: 6,
				alwaysActive: 10,
				active: 22,
				hasSharedExpert: true,
			});
		});

		it("omits model-level MoE stats for an explicitly requested shard", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt" },
					"model.layers.0.mlp.experts.0.weight": { dtype: "F32", shape: [10], data_offsets: [0, 0] },
				},
				0,
				{ num_experts_per_tok: 2, num_local_experts: 4 },
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/synthetic-sharded-moe",
				path: "model-00001-of-00002.safetensors",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCount, { F32: 10 });
			assert.strictEqual(parse.moe, undefined);
		});

		it("leaves the MTP head and n-gram table out of the MoE split", async () => {
			const fetch = fetchForFile(
				{
					__metadata__: { format: "pt" },
					"model.embed_tokens.weight": { dtype: "BF16", shape: [10], data_offsets: [0, 0] },
					"model.layers.0.mlp.experts.gate_up_proj": { dtype: "BF16", shape: [4, 5], data_offsets: [0, 0] },
					"model.layers.1.ple.ple_embedding.ngram_embedding.weight": {
						dtype: "BF16",
						shape: [1_000, 4],
						data_offsets: [0, 0],
					},
					"mtp.layers.0.mlp.experts.gate_up_proj": { dtype: "BF16", shape: [4, 25], data_offsets: [0, 0] },
				},
				0,
				{
					num_experts_per_tok: 2,
					num_experts: 4,
					ngram_vocab_size_base: 1_000,
					ple_embed_dim: 4,
					mtp_num_hidden_layers: 1,
				},
			);

			const parse = await parseSafetensorsMetadata({
				repo: "some-user/synthetic-moe-with-mtp",
				path: "model.safetensors",
				computeParametersCount: true,
				fetch,
			});

			assert(!parse.sharded);
			assert.deepStrictEqual(parse.parameterCountByComponent, { ngram: 4_000, mtp: 100 });
			// Without the MTP experts in the routed pool and the table in the always-active part.
			assert.deepStrictEqual(parse.moe, {
				numExperts: 4,
				topK: 2,
				perExpert: 5,
				alwaysActive: 10,
				active: 20,
				hasSharedExpert: false,
			});
		});

		it("computes MoE active-params for Mixtral-style per-expert layout", async () => {
			const parse = await parseSafetensorsMetadata({
				repo: "mistralai/Mixtral-8x7B-v0.1",
				computeParametersCount: true,
				revision: "fc7ac94680e38d7348cfa806e51218e6273104b0",
			});

			assert(parse.sharded);
			assert(parse.moe);
			assert.deepStrictEqual(parse.moe, {
				numExperts: 8,
				topK: 2,
				perExpert: 5_637_144_576,
				alwaysActive: 1_605_636_096,
				active: 12_879_925_248,
				hasSharedExpert: false,
			});
			assert.strictEqual(
				parse.moe.alwaysActive + parse.moe.numExperts * parse.moe.perExpert,
				sum(Object.values(parse.parameterCount)),
			);
		});

		it("computes MoE active-params for Qwen3's per-expert layout", async () => {
			const parse = await parseSafetensorsMetadata({
				repo: "Qwen/Qwen3-30B-A3B",
				computeParametersCount: true,
				revision: "ad44e777bcd18fa416d9da3bd8f70d33ebb85d39",
			});

			assert(parse.sharded);
			assert.deepStrictEqual(parse.moe, {
				numExperts: 128,
				topK: 8,
				perExpert: 226_492_416,
				alwaysActive: 1_541_093_376,
				active: 3_353_032_704,
				hasSharedExpert: false,
			});
		});

		it("reads Gemma 4's top_k_experts", async () => {
			const parse = await parseSafetensorsMetadata({
				repo: "google/gemma-4-26B-A4B-it",
				computeParametersCount: true,
				revision: "4d7ae4984b7db7de8f8457170b3f1a419ee76d52",
			});

			assert(parse.sharded);
			// The card's 3.8B active, plus the 0.57B vision tower. Its shared expert is the dense
			// `mlp`, which no config field names, so `hasSharedExpert` stays false.
			assert.deepStrictEqual(parse.moe, {
				numExperts: 128,
				topK: 8,
				perExpert: 178_421_760,
				alwaysActive: 2_967_950_926,
				active: 4_395_325_006,
				hasSharedExpert: false,
			});
		});

		it("detects shared experts (DeepSeek-V2-Lite)", async () => {
			const parse = await parseSafetensorsMetadata({
				repo: "deepseek-ai/DeepSeek-V2-Lite",
				computeParametersCount: true,
				revision: "604d5664dddd88a0433dbae533b7fe9472482de0",
			});

			assert(parse.sharded);
			assert.deepStrictEqual(parse.moe, {
				numExperts: 64,
				topK: 6,
				perExpert: 224_919_552,
				alwaysActive: 1_311_632_896,
				active: 2_661_150_208,
				hasSharedExpert: true,
			});
		});

		it("omits `moe` for dense models", async () => {
			const parse = await parseSafetensorsMetadata({
				repo: "google-bert/bert-base-uncased",
				computeParametersCount: true,
				revision: "86b5e0934494bd15c9632b12f734a8a67f723594",
			});

			assert(!parse.sharded);
			assert.strictEqual(parse.moe, undefined);
		});
	});

	it("should detect sharded safetensors filename", async () => {
		const safetensorsFilename = "model_00005-of-00072.safetensors"; // https://huggingface.co/bigscience/bloom/blob/4d8e28c67403974b0f17a4ac5992e4ba0b0dbb6f/model_00005-of-00072.safetensors
		const safetensorsShardFileInfo = parseSafetensorsShardFilename(safetensorsFilename);

		assert.strictEqual(safetensorsShardFileInfo?.prefix, "model_");
		assert.strictEqual(safetensorsShardFileInfo?.basePrefix, "model");
		assert.strictEqual(safetensorsShardFileInfo?.shard, "00005");
		assert.strictEqual(safetensorsShardFileInfo?.total, "00072");
	});

	it("should detect sharded safetensors filename with 6 digits", async () => {
		const safetensorsFilename = "model-00001-of-000163.safetensors"; // https://huggingface.co/deepseek-ai/DeepSeek-V3.2-Exp/blob/main/model-00001-of-000163.safetensors
		const safetensorsShardFileInfo = parseSafetensorsShardFilename(safetensorsFilename);

		assert.strictEqual(safetensorsShardFileInfo?.prefix, "model-");
		assert.strictEqual(safetensorsShardFileInfo?.basePrefix, "model");
		assert.strictEqual(safetensorsShardFileInfo?.shard, "00001");
		assert.strictEqual(safetensorsShardFileInfo?.total, "000163");
	});

	describe("sub-byte data types", () => {
		const tensor = (dtype: Dtype, shape: number[]): TensorInfo => ({ dtype, shape, data_offsets: [0, 0] });
		/// `__metadata__` is always present in a real header and must never be counted as a tensor.
		const header = (tensors: Record<string, TensorInfo>): SafetensorsFileHeader => {
			const built: SafetensorsFileHeader = { ...tensors };
			built.__metadata__ = { format: "pt" };
			return built;
		};

		it("counts sub-byte weight dtypes at face value", () => {
			// These hold weights directly rather than being packed into an integer container, so one
			// element is one parameter.
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				header({
					tensor_f4: tensor("F4", [10, 20]),
					tensor_fp4: tensor("FP4", [100, 200]),
					tensor_f6_e2m3: tensor("F6_E2M3", [5, 10]),
					tensor_f6_e3m2: tensor("F6_E3M2", [8, 12]),
				}),
			);

			assert.deepStrictEqual(parameterCount, { F4: 200, FP4: 20_000, F6_E2M3: 50, F6_E3M2: 96 });
		});

		it("never counts exponent-only dtypes, even with no quantization_config", () => {
			// E8M0 / UE8 / F8_E8M0 exist solely to hold MX-style block scales, so they are never
			// parameters — and a model can ship them without declaring a quantization_config at all.
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				header({
					weights: tensor("F4", [10, 20]),
					scales_e8m0: tensor("E8M0", [4, 6]),
					scales_ue8: tensor("UE8", [50, 100]),
					scales_f8_e8m0: tensor("F8_E8M0", [7, 8]),
				}),
			);

			assert.deepStrictEqual(parameterCount, { F4: 200 });
		});

		it("skips scalar tensors", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				header({
					scalar: tensor("F32", []),
					real: tensor("F32", [3, 4]),
				}),
			);

			assert.deepStrictEqual(parameterCount, { F32: 12 });
		});

		it("counts mxfp4 U8 weights whatever the tensors are named", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				header({
					"layers.0.mlp.up_proj": tensor("U8", [8, 64, 32]),
					"layers.0.mlp.up_proj_scale": tensor("U8", [8, 64, 2]),
					"layers.0.mlp.down_proj_blocks": tensor("U8", [8, 64, 32]),
					"layers.0.mlp.down_proj_scales": tensor("U8", [8, 64, 2]),
					"layers.0.mlp.gate_proj.weight_packed": tensor("U8", [8, 64, 32]),
					"layers.0.mlp.gate_proj.weight_scale": tensor("U8", [8, 64, 2]),
					"layers.0.mlp.output_scale": tensor("F32", [64]),
					"layers.0.attn.weight": tensor("BF16", [64, 64]),
				}),
				{ quant_method: "mxfp4" },
			);

			assert.deepStrictEqual(parameterCount, { U8: 98_304, F32: 64, BF16: 4_096 });
		});

		it("leaves the same tensors at face value without an mxfp4 config", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				header({
					"layers.0.mlp.up_proj": tensor("U8", [4, 4]),
					"layers.0.mlp.up_proj_scale": tensor("U8", [4, 1]),
				}),
			);

			assert.deepStrictEqual(parameterCount, { U8: 20 });
		});
	});

	describe("computeParameterCountByComponent", () => {
		const countByComponent = (...args: Parameters<typeof findComponentTensors>) =>
			computeParameterCountByComponent(findComponentTensors(...args));
		const tensor = (dtype: Dtype, shape: number[]): TensorInfo => ({ dtype, shape, data_offsets: [0, 0] });
		const ngramShard = (index: number, rows: number): Record<string, TensorInfo> => ({
			[`model.language_model.layers.1.ple.ple_embedding.ngram_embedding.shard_${index}.weight`]: tensor("BF16", [
				rows,
				4,
			]),
		});

		it("reports the n-gram table and MTP head a Qwen config declares", () => {
			const components = countByComponent(
				[
					{ ...ngramShard(0, 8_032), "model.language_model.layers.1.ple.key_proj.weight": tensor("BF16", [64, 64]) },
					{ ...ngramShard(1, 8_032), "mtp.layers.0.mlp.weight": tensor("BF16", [10, 10]) },
				],
				{ text_config: { ngram_vocab_size_base: 1_000, ple_embed_dim: 64, mtp_num_hidden_layers: 1 } },
			);

			// 64_256 stored for 64_000 declared: each head's rows are rounded up from the base
			assert.deepStrictEqual(components, { ngram: 64_256, mtp: 100 });
		});

		it("drops a table that does not add up to the size the config declares", () => {
			const components = countByComponent(
				[{ ...ngramShard(0, 8_032), "mtp.layers.0.mlp.weight": tensor("BF16", [10, 10]) }],
				{ text_config: { ngram_vocab_size_base: 1_000, ple_embed_dim: 64, mtp_num_hidden_layers: 1 } },
			);

			assert.deepStrictEqual(components, { mtp: 100 });
		});

		it("reports nothing the config does not declare", () => {
			const components = countByComponent(
				[{ ...ngramShard(0, 16_000), "mtp.layers.0.mlp.weight": tensor("BF16", [10, 10]) }],
				{},
			);

			assert.strictEqual(components, undefined);
		});

		it("counts DeepSeek Engram tables and a packed DSpark draft model with the parameterCount rules", () => {
			const quantConfig = { quant_method: "fp8", expert_dtype: "fp4" };
			const components = countByComponent(
				[
					{
						"layers.1.engram.embed.weight": tensor("F8_E4M3", [100, 8]),
						"layers.1.engram.embed.scale": tensor("F8_E8M0", [100, 1]),
						"layers.14.engram.embed.weight": tensor("F8_E4M3", [200, 8]),
						"layers.1.engram.wkv.weight": tensor("F8_E4M3", [8, 8]),
						"mtp.0.ffn.experts.0.w1.weight": tensor("I8", [4, 4]),
						"mtp.0.attn.wq.weight": tensor("F8_E4M3", [4, 4]),
					},
				],
				{
					quantization_config: quantConfig,
					text_config: {
						engram_num_embeddings: [100, 200],
						engram_head_dim: 8,
						num_nextn_predict_layers: 3,
						dspark_block_size: 5,
					},
				},
				quantConfig,
			);

			// the I8 experts hold two FP4 parameters per byte, and the block scales none
			assert.deepStrictEqual(components, { engram: 2_400, dspark: 48 });
		});

		it("reads the declaration from any sub-config", () => {
			const header = { "model.mtp.layers.0.mlp.weight": tensor("BF16", [10, 10]) };

			assert.deepStrictEqual(countByComponent([header], { mtp_config: { num_nextn_predict_layers: 8 } }), { mtp: 100 });
			assert.deepStrictEqual(countByComponent([header], { backbone_configs: { text_config: { num_mtp_layers: 3 } } }), {
				mtp: 100,
			});
		});

		it("reports the weights of an MTP head the config switches off", () => {
			const components = countByComponent([{ "mtp.layers.0.mlp.weight": tensor("BF16", [10, 10]) }], {
				text_config: { mtp_num_hidden_layers: 0 },
			});

			assert.deepStrictEqual(components, { mtp: 100 });
		});

		it("reports a DSpark draft model declared without an MTP layer count", () => {
			const components = countByComponent([{ "model.mtp.0.self_attn.weight": tensor("BF16", [10, 10]) }], {
				dspark_block_size: 7,
				num_nextn_predict_layers: 0,
			});

			assert.deepStrictEqual(components, { dspark: 100 });
		});

		describe("MTP modules stored as extra layers (DeepSeek-V3 layout)", () => {
			const layer = (prefix: string, index: number): Record<string, TensorInfo> => ({
				[`${prefix}.layers.${index}.mlp.weight`]: tensor("BF16", [10, 10]),
			});
			const mtpModule = (index: number): Record<string, TensorInfo> => ({
				...layer("model", index),
				[`model.layers.${index}.enorm.weight`]: tensor("BF16", [10]),
				[`model.layers.${index}.eh_proj.weight`]: tensor("BF16", [10, 20]),
				[`model.layers.${index}.embed_tokens.weight`]: tensor("BF16", [50, 10]),
			});

			it("reports the layers that come after the declared ones", () => {
				const components = countByComponent(
					[
						{ ...layer("model", 0), ...layer("model", 1) },
						{ ...mtpModule(2), "lm_head.weight": tensor("BF16", [50, 10]) },
					],
					{ num_hidden_layers: 2, num_nextn_predict_layers: 1 },
				);

				assert.deepStrictEqual(components, { mtp: 810 });
			});

			it("reports nothing when they are not as many as declared", () => {
				const components = countByComponent([{ ...layer("model", 0), ...layer("model", 1), ...mtpModule(2) }], {
					num_hidden_layers: 2,
					num_nextn_predict_layers: 2,
				});

				assert.strictEqual(components, undefined);
			});

			it("reports nothing when they are among the declared layers", () => {
				const components = countByComponent([{ ...layer("model", 0), ...layer("model", 1), ...mtpModule(2) }], {
					num_hidden_layers: 3,
					num_nextn_predict_layers: 1,
				});

				assert.strictEqual(components, undefined);
			});

			it("leaves alone another tower that happens to have as many layers", () => {
				const components = countByComponent(
					[
						{
							...layer("model", 0),
							...layer("model", 1),
							...layer("vision", 0),
							...layer("vision", 1),
							...layer("vision", 2),
						},
					],
					{
						text_config: { num_hidden_layers: 2, num_nextn_predict_layers: 1 },
						vision_config: { num_hidden_layers: 3 },
					},
				);

				assert.strictEqual(components, undefined);
			});
		});

		it("reports LongCat n-gram tables, without their projections", () => {
			const components = countByComponent(
				[
					{
						"model.ngram_embeddings.embedders.0.weight": tensor("BF16", [1_001, 4]),
						"model.ngram_embeddings.embedders.1.weight": tensor("BF16", [1_003, 4]),
						"model.ngram_embeddings.post_projs.0.weight": tensor("BF16", [8, 4]),
					},
				],
				// 100 text tokens x 10 rows each, 8 values per row split between the 2 tables
				{ text_vocab_size: 100, ngram_vocab_size_ratio: 10, hidden_size: 8, vision_config: { hidden_size: 32 } },
			);

			assert.deepStrictEqual(components, { ngram: 8_016 });
		});

		it("reports Tencent Hy Engram tables, without their projections", () => {
			const components = countByComponent(
				[
					{
						"model.layers.1.engram_layer.multi_head_embedding.embedding.weight": tensor("BF16", [420, 4]),
						"model.layers.1.engram_layer.key_projs.0.weight": tensor("BF16", [8, 8]),
					},
				],
				{
					text_config: {
						// one layer, two n-gram sizes of two heads each
						engram_layer_head_vocab_sizes: {
							"2": [
								[101, 103],
								[107, 109],
							],
						},
						engram_n_embed_per_ngram: 8,
						engram_n_head_per_ngram: 2,
					},
				},
			);

			assert.deepStrictEqual(components, { engram: 1_680 });
		});

		describe("DFly draft model (Tencent Hy)", () => {
			const dflyLayer = (index: number): Record<string, TensorInfo> => ({
				[`model.dfly_layers.${index}.mlp.up_proj.weight`]: tensor("BF16", [10, 10]),
			});
			const header = {
				...dflyLayer(0),
				...dflyLayer(1),
				"model.dfly_layers.mtp_fusion.eh_proj.weight": tensor("BF16", [10, 20]),
				"model.layers.0.mlp.up_proj.weight": tensor("BF16", [10, 10]),
			};

			it("reports its layers and the modules around them", () => {
				assert.deepStrictEqual(countByComponent([header], { dfly_num_hidden_layers: 2 }), { dfly: 400 });
			});

			it("reports nothing when its layers are not as many as declared", () => {
				assert.strictEqual(countByComponent([header], { dfly_num_hidden_layers: 3 }), undefined);
				assert.strictEqual(countByComponent([header], {}), undefined);
			});
		});

		it("does not throw on a config with unexpected values", () => {
			const components = countByComponent(
				[{ "model.layers.1.engram_layer.multi_head_embedding.embedding.weight": tensor("BF16", [420, 4]) }],
				{ engram_layer_head_vocab_sizes: null, engram_num_embeddings: "many", text_config: null, mtp_config: [1] },
			);

			assert.strictEqual(components, undefined);
		});
	});

	describe("MLX packed weights", () => {
		const tensor = (dtype: Dtype, shape: number[]): TensorInfo => ({ dtype, shape, data_offsets: [0, 0] });

		for (const [bits, storedElements] of [
			[4, 12],
			[6, 18],
			[8, 24],
		] as const) {
			it(`reports the same logical count for ${bits}-bit U32 weights`, () => {
				const parameterCount = computeNumOfParamsByDtypeSingleFile(
					{
						"quantized.weight": tensor("U32", [storedElements]),
						"quantized.scales": tensor("BF16", [3]),
						"quantized.biases": tensor("BF16", [3]),
						"quantized.bias": tensor("BF16", [2]),
						"dense.weight": tensor("BF16", [5]),
					},
					{ quant_method: "mlx", mode: "affine", bits, group_size: 64 },
				);

				// Singular `.bias` is learned; only MLX's plural `.biases` is quantization state.
				assert.deepStrictEqual(parameterCount, { U32: 96, BF16: 7 });
			});
		}

		it("uses per-module bit widths and leaves explicitly unquantized modules alone", () => {
			const quantConfig = {
				quant_method: "mlx",
				mode: "affine",
				bits: 8,
				group_size: 64,
				four_bit: { bits: 4 },
				dense: false,
			};
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{
					"four_bit.weight": tensor("U32", [12]),
					"four_bit.scales": tensor("BF16", [1]),
					"four_bit.biases": tensor("BF16", [1]),
					"dense.weight": tensor("U32", [12]),
				},
				quantConfig,
			);

			assert.deepStrictEqual(parameterCount, { U32: 108 });
		});

		it("applies MLX defaults independently inside partial per-module overrides", () => {
			const quantConfig: MlxQuantizationConfig = {
				quant_method: "mlx",
				mode: "affine",
				bits: 8,
				group_size: 64,
				partial_affine: { group_size: 32 },
				partial_mxfp4: { mode: "mxfp4" },
			};
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{
					"partial_affine.weight": tensor("U32", [12]),
					"partial_affine.scales": tensor("BF16", [1]),
					"partial_affine.biases": tensor("BF16", [1]),
					"partial_mxfp4.weight": tensor("U32", [12]),
					"partial_mxfp4.scales": tensor("U8", [1]),
				},
				quantConfig,
			);

			assert.deepStrictEqual(parameterCount, { U32: 192 });
		});

		it("does not trust explicit overrides without their serialized quantization state", () => {
			const quantConfig: MlxQuantizationConfig = {
				quant_method: "mlx",
				mode: "affine",
				bits: 4,
				group_size: 64,
				quantized: { bits: 4 },
			};
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{ "quantized.weight": tensor("U32", [12]) },
				quantConfig,
			);

			assert.deepStrictEqual(parameterCount, { U32: 12 });
		});

		it("keeps orphan plural tensors that do not belong to a packed module", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{
					"quantized.weight": tensor("U32", [12]),
					"quantized.scales": tensor("BF16", [3]),
					"quantized.biases": tensor("BF16", [3]),
					"learned.scales": tensor("BF16", [4]),
					"learned.biases": tensor("BF16", [5]),
				},
				{ quant_method: "mlx", mode: "affine", bits: 4, group_size: 64 },
			);

			assert.deepStrictEqual(parameterCount, { U32: 96, BF16: 9 });
		});

		it("only treats plural biases as affine quantization state", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{
					"quantized.weight": tensor("U32", [12]),
					"quantized.scales": tensor("U8", [3]),
					"quantized.biases": tensor("BF16", [4]),
				},
				{ quant_method: "mlx", mode: "mxfp4", bits: 4, group_size: 32 },
			);

			assert.deepStrictEqual(parameterCount, { U32: 96, BF16: 4 });
		});

		it("does not inflate weights for unsupported bit widths", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{
					"quantized.weight": tensor("U32", [12]),
					"quantized.scales": tensor("BF16", [3]),
				},
				{ quant_method: "mlx", mode: "affine", bits: 1, group_size: 64 },
			);

			assert.deepStrictEqual(parameterCount, { U32: 12, BF16: 3 });
		});

		it("ignores malformed non-string modes", () => {
			const parameterCount = computeNumOfParamsByDtypeSingleFile(
				{
					"quantized.weight": tensor("U32", [12]),
					"quantized.scales": tensor("BF16", [3]),
				},
				{ quant_method: "mlx", mode: 1 as unknown as string, bits: 4, group_size: 64 },
			);

			assert.deepStrictEqual(parameterCount, { U32: 12, BF16: 3 });
		});
	});

	it("fetch info for GPTQ quantized 8B model", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "RedHatAI/Meta-Llama-3.1-8B-Instruct-quantized.w4a16",
			revision: "3921b6aee65496a708b0af456c964ceca7423193",
			computeParametersCount: true,
		});

		const parameterCount = parse.parameterCount;
		assert.ok(parameterCount);
		assert.ok(parameterCount.I32);
		assert.ok(parameterCount.F16);
		assert.strictEqual(parameterCount.I32, 6_979_321_856);
		assert.strictEqual(parameterCount.F16, 1_052_315_648);

		const parameterCountTotal =
			parse.parameterTotal ??
			sum(
				Object.entries(parameterCount)
					.filter(([, value]) => typeof value === "number")
					.map(([, value]) => value as number),
			);

		assert.strictEqual(parameterCountTotal, 8_031_637_504);
	});

	it("fetch info for openai/gpt-oss-20b (large sharded model)", async () => {
		const parse = await parseSafetensorsMetadata({
			repo: "openai/gpt-oss-20b",
			computeParametersCount: true,
			revision: "bbf09307421df45099c1e7dcbd64e3106ce5b403",
		});

		assert(parse.sharded);

		assert.ok(Object.keys(parse.headers).length > 1);
		assert.ok(parse.parameterCount);

		const totalParams = parse.parameterTotal || sum(Object.values(parse.parameterCount));

		// 20.9B, matching OpenAI's published figure. Previously 21_511_953_984, which counted the
		// 597_196_800 `..._scales` UE8M0 block exponents as parameters (+2.86%).
		assert.strictEqual(totalParams, 20_914_757_184);
		assert.deepStrictEqual(parse.parameterCount, { BF16: 1_804_459_584, U8: 19_110_297_600 });

		assert.strictEqual(Object.keys(parse.headers).length, 3);
	});

	it("excludes mxfp4 block scales stored as `..._scales` (openai/gpt-oss-120b)", async () => {
		// gpt-oss joins the scales suffix with an underscore rather than a dot, so it slips past the
		// dotted auxiliary-suffix list. Counting the 3_583_180_800 U8 scales reported 120_412_337_472
		// (120.4B) for a model OpenAI documents as 116.8B / "117B".
		const parse = await parseSafetensorsMetadata({
			repo: "openai/gpt-oss-120b",
			revision: "b5c939de8f754692c1647ca79fbf85e8c1e70f8a",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 15);
		assert.deepStrictEqual(parse.parameterCount, {
			BF16: 2_167_371_072,
			U8: 114_661_785_600, // 57_330_892_800 packed bytes x 2, scales excluded
		});
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 116_829_156_672);
	});

	it("counts mxfp4 weights named `up_proj` / `up_proj_scale` (Amazon-FMR/Ergo)", async () => {
		// face value reported 598_207_921_920
		const parse = await parseSafetensorsMetadata({
			repo: "Amazon-FMR/Ergo",
			revision: "5700ec7df58ec686f71aff5705e640c03aa530f9",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 65);
		assert.deepStrictEqual(
			parse.headers["model-00003-of-00065.safetensors"]["layers.1.feed_forward.up_proj"].shape,
			[256, 4096, 4096],
		);
		assert.deepStrictEqual(parse.parameterCount, {
			F32: 2_283_306_752,
			BF16: 20_935_868_416,
			U8: 1_082_331_758_592, // 541_165_879_296 packed bytes x 2, scales excluded
		});
		// exactly the Amazon-FMR/Ergo-bf16 parameter count
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 1_105_550_933_760);
	});

	it("excludes bitsandbytes double-quantization state (unsloth/Meta-Llama-3.1-8B-Instruct-bnb-4bit)", async () => {
		// `absmax` shares the weights' U8 container, so it was counted *and* doubled by the 4-bit
		// packing factor — the same double error `weight_shape` had. Reported 8_248_929_342 for a
		// model whose true size is Llama-3.1-8B's 8_030_261_248 (+2.72%).
		const parse = await parseSafetensorsMetadata({
			repo: "unsloth/Meta-Llama-3.1-8B-Instruct-bnb-4bit",
			revision: "f15c379fb32bb402fa06a7ae9aecb1febf4b79ec",
			computeParametersCount: true,
		});

		assert(!parse.sharded);
		assert.deepStrictEqual(parse.parameterCount, {
			BF16: 1_050_939_392,
			U8: 6_979_321_856, // 3_489_660_928 packed bytes x 2
		});
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 8_030_261_248);
		// the nested quant state (`nested_absmax` / `nested_quant_map` / `quant_map`) was the whole
		// of the previously reported F32 count, so the dtype drops out entirely
		assert.strictEqual(parse.parameterCount.F32, undefined);
	});

	it("excludes compressed-tensors `weight_g_idx` actorder indices (RedHatAI/Llama-3.3-70B-Instruct-quantized.w4a16)", async () => {
		// `actorder: "group"` makes the pack-quantized compressor emit one I32 permutation index per
		// input column. Being an integer container it was counted *and* multiplied by the packing
		// factor: 6_225_920 indices x 8 = 49_807_360 phantom parameters.
		const parse = await parseSafetensorsMetadata({
			repo: "RedHatAI/Llama-3.3-70B-Instruct-quantized.w4a16",
			revision: "7177921dd02c6436cc78d40861f497df2f575201",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 8);
		assert.deepStrictEqual(parse.parameterCount, {
			I32: 68_451_041_280,
			BF16: 2_102_665_216,
		});
		// exactly the unquantized meta-llama/Llama-3.3-70B-Instruct parameter count
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 70_553_706_496);
		// `weight_shape` is `torch.tensor(shape)`, i.e. I64 here rather than I32 — also excluded
		assert.strictEqual(parse.parameterCount.I64, undefined);
	});

	describe("getQuantizationMultiplier", () => {
		const EXPERT = "model.layers.0.ffn.experts.3.w1.weight";

		describe("fp8 with expert_dtype", () => {
			const fp8 = { quant_method: "fp8" };

			it("packs routed experts at the declared expert width", () => {
				// DeepSeek-V4-Pro: fp8 attention, fp4 experts packed two-per-byte in I8
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "I8", fp8, "fp4"), 2);
			});

			it("reads the expert width from quantization_config for direct callers", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "I8", { ...fp8, expert_dtype: "fp4" }), 2);
			});

			it("prefers the quantizer's expert width over the legacy model-level fallback", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "I8", { ...fp8, expert_dtype: "fp8" }, "fp4"), 1);
			});

			it.each([4, {}, null])("ignores a malformed expert_dtype (%j)", (expertDtype) => {
				// Config is parsed from untrusted JSON, which may not match the TypeScript interface.
				assert.strictEqual(
					getQuantizationMultiplier(EXPERT, "I8", { ...fp8, expert_dtype: expertDtype as unknown as string }),
					1,
				);
			});

			it("leaves shared experts alone — they're dense, not routed", () => {
				const shared = "model.layers.0.ffn.shared_experts.w1.weight";
				assert.strictEqual(getQuantizationMultiplier(shared, "I8", fp8, "fp4"), 1);
			});

			it("does not apply the expert width to non-expert integer tensors", () => {
				// The bug this guards: `expert_dtype` used to apply to every integer container, so a
				// routing table or other bookkeeping was inflated by the packing factor — 8x for I32.
				assert.strictEqual(getQuantizationMultiplier("model.layers.0.ffn.gate.tid2eid", "I32", fp8, "fp4"), 1);
				assert.strictEqual(getQuantizationMultiplier("model.layers.0.attn.wkv.weight", "I8", fp8, "fp4"), 1);
			});

			it("leaves fp8 experts unpacked — one value per byte", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "F8_E4M3", fp8, "fp4"), 1);
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "I8", fp8, "fp8"), 1);
			});

			it("is a no-op without expert_dtype", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "I8", fp8, undefined), 1);
			});
		});

		describe("fp8 with store_dtype", () => {
			// MiMo-V2.6 spells the packed-expert declaration `store_dtype` and uses U8 containers.
			const mimo = { quant_method: "fp8", store_dtype: "mxfp4" };

			it("packs routed experts two-per-byte in either 8-bit container", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", mimo), 2);
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "I8", mimo), 2);
			});

			it("leaves everything that is not a packed routed expert alone", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "F8_E4M3", mimo), 1);
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "BF16", mimo), 1);
				assert.strictEqual(getQuantizationMultiplier("model.layers.0.mlp.gate_proj.weight", "U8", mimo), 1);
				assert.strictEqual(getQuantizationMultiplier("model.layers.0.ffn.shared_experts.w1.weight", "U8", mimo), 1);
				assert.strictEqual(getQuantizationMultiplier("model.layers.0.self_attn.qkv_proj.weight", "F8_E4M3", mimo), 1);
				assert.strictEqual(getQuantizationMultiplier("model.layers.0.mlp.gate.tid2eid", "I32", mimo), 1);
			});

			it("is a no-op for a store_dtype that isn't sub-byte", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", { ...mimo, store_dtype: "fp8" }), 1);
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", { ...mimo, store_dtype: "bf16" }), 1);
			});

			it("defers to an explicit expert_dtype, in the quantizer or at the model level", () => {
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", { ...mimo, expert_dtype: "fp8" }), 1);
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", mimo, "fp8"), 1);
				assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", { ...mimo, expert_dtype: "fp4" }), 2);
			});

			it.each([4, {}, null])("ignores a malformed store_dtype (%j)", (storeDtype) => {
				assert.strictEqual(
					getQuantizationMultiplier(EXPERT, "U8", { ...mimo, store_dtype: storeDtype as unknown as string }),
					1,
				);
			});
		});

		describe("compressed-tensors packing factor", () => {
			const packed = (numBits: number) => ({
				quant_method: "compressed-tensors",
				format: "pack-quantized",
				config_groups: { group_0: { weights: { num_bits: numBits } } },
			});
			const name = "model.layers.0.mlp.down_proj.weight_packed";

			it("packs 4-bit eight-per-I32 and two-per-U8", () => {
				assert.strictEqual(getQuantizationMultiplier(name, "I32", packed(4)), 8);
				assert.strictEqual(getQuantizationMultiplier(name, "U8", packed(4)), 2);
			});

			it("packs 2-bit sixteen-per-I32", () => {
				assert.strictEqual(getQuantizationMultiplier(name, "I32", packed(2)), 16);
			});

			it("uses the exact ratio for widths that don't divide the container", () => {
				// Dense cross-element packing: 32 values occupy exactly num_bits I32 words, so an I32
				// holds 32/3 values. Flooring to 10 undercounts a 3-bit model by 6%.
				assert.strictEqual(getQuantizationMultiplier(name, "I32", packed(3)), 32 / 3);
				assert.strictEqual(getQuantizationMultiplier(name, "I32", packed(5)), 32 / 5);
			});

			it("does not pack when the width fills the container", () => {
				assert.strictEqual(getQuantizationMultiplier(name, "I8", packed(8)), 1);
			});
		});

		describe("modelopt (NVIDIA ModelOpt)", () => {
			const nvfp4 = { quant_method: "modelopt", quant_algo: "NVFP4" };
			const dense = "model.layers.0.mlp.down_proj.weight";

			it("packs NVFP4 weights two-per-U8", () => {
				assert.strictEqual(getQuantizationMultiplier(dense, "U8", nvfp4), 2);
				assert.strictEqual(getQuantizationMultiplier(dense, "U8", { ...nvfp4, quant_algo: "W4A16_NVFP4" }), 2);
			});

			it("leaves non-integer dtypes and FP8 exports alone", () => {
				assert.strictEqual(getQuantizationMultiplier(dense, "F8_E4M3", nvfp4), 1);
				assert.strictEqual(getQuantizationMultiplier(dense, "BF16", nvfp4), 1);
				assert.strictEqual(getQuantizationMultiplier(dense, "U8", { ...nvfp4, quant_algo: "FP8" }), 1);
				assert.strictEqual(getQuantizationMultiplier(dense, "U8", { quant_method: "modelopt" }), 1);
			});

			it("does not pack modules excluded from quantization", () => {
				const config = { ...nvfp4, modules_to_not_convert: ["lm_head"] };
				assert.strictEqual(getQuantizationMultiplier("lm_head.weight", "U8", config), 1);
			});

			describe("MIXED_PRECISION (nvidia/Qwen3.6-35B-A3B-NVFP4)", () => {
				const mixed = {
					quant_method: "modelopt",
					quant_algo: "MIXED_PRECISION",
					quantized_layers: {
						"model.language_model.layers.0.linear_attn.out_proj": { quant_algo: "FP8" },
						"model.language_model.layers.0.mlp.experts": { quant_algo: "W4A16_NVFP4" },
						"model.language_model.layers.0.mlp.shared_expert.up_proj": { quant_algo: "W4A16_NVFP4" },
					},
				};

				it("resolves the per-module algorithm, including parent containers like `…mlp.experts`", () => {
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.mlp.experts.7.down_proj.weight", "U8", mixed),
						2,
					);
					// fused 3D expert tensor directly under the container
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.mlp.experts.gate_up_proj", "U8", mixed),
						2,
					);
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.mlp.shared_expert.up_proj.weight", "U8", mixed),
						2,
					);
				});

				it("does not pack FP8 modules or modules the config doesn't list", () => {
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.linear_attn.out_proj.weight", "U8", mixed),
						1,
					);
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.mlp.gate.weight", "U8", mixed),
						1,
					);
					// prefix match is on module boundaries: `…experts` must not cover `…experts_gate`
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.mlp.experts_gate.weight", "U8", mixed),
						1,
					);
				});

				it("lets a module-level FP8 entry override a global NVFP4 algorithm", () => {
					const config = { ...mixed, quant_algo: "NVFP4" };
					assert.strictEqual(
						getQuantizationMultiplier("model.language_model.layers.0.linear_attn.out_proj.weight", "U8", config),
						1,
					);
				});
			});

			it("counts an NVFP4 export at its unquantized size, without block scales", () => {
				const tensor = (dtype: Dtype, shape: number[]): TensorInfo => ({ dtype, shape, data_offsets: [0, 0] });
				// 64x128 logical weight: 64x64 packed bytes, one FP8 scale per 16 values, FP32 global scales
				const parameterCount = computeNumOfParamsByDtypeSingleFile(
					{
						"model.layers.0.mlp.down_proj.weight": tensor("U8", [64, 64]),
						"model.layers.0.mlp.down_proj.weight_scale": tensor("F8_E4M3", [64, 8]),
						"model.layers.0.mlp.down_proj.weight_scale_2": tensor("F32", [1]),
						"model.layers.0.mlp.down_proj.input_scale": tensor("F32", [1]),
						// underscored scales: e.g. in meta-models/Muse-Spark-Open-816B-A42B-NVFP4
						"model.layers.0.mlp.experts.gate_up_proj": tensor("U8", [2, 256, 64]),
						"model.layers.0.mlp.experts.gate_up_proj_weight_scale": tensor("F8_E4M3", [2, 256, 8]),
						"model.layers.0.mlp.experts.gate_up_proj_weight_scale_2": tensor("F32", [2]),
						"model.layers.0.mlp.experts.gate_up_proj_input_scale": tensor("F32", [2]),
						"lm_head.weight": tensor("BF16", [10, 128]),
					},
					{ quant_method: "modelopt", quant_algo: "NVFP4", modules_to_not_convert: ["lm_head"] },
				);
				assert.deepStrictEqual(parameterCount, { U8: 64 * 128 + 2 * 256 * 128, BF16: 1280 });
			});
		});

		describe("fp8 with fused expert scales", () => {
			const tensor = (dtype: Dtype, shape: number[]): TensorInfo => ({ dtype, shape, data_offsets: [0, 0] });

			it("excludes underscore-joined `…_weight_scale` block scales (thinkingmachines/Inkling-2-Small-MXFP8)", () => {
				// MXFP8: F8_E4M3 weights with one UE8M0 exponent per 32 values, stored as plain U8
				const parameterCount = computeNumOfParamsByDtypeSingleFile(
					{
						"model.llm.layers.0.mlp.experts.w1": tensor("F8_E4M3", [4, 256, 128]),
						"model.llm.layers.0.mlp.experts.w1_weight_scale": tensor("U8", [4, 256, 4]),
						"model.llm.layers.0.mlp.experts.w2_weight_scale": tensor("U8", [4, 128, 8]),
						"model.llm.layers.0.mlp.experts.w2": tensor("F8_E4M3", [4, 128, 256]),
						"model.llm.layers.0.attn.wq.weight": tensor("BF16", [128, 128]),
						"model.llm.unembed.weight": tensor("BF16", [10, 128]),
					},
					{
						quant_method: "fp8",
						modules_to_not_convert: ["model.llm.unembed", "model.visual", "model.llm.layers.*.attn.*"],
					},
				);
				assert.deepStrictEqual(parameterCount, { F8_E4M3: 2 * 4 * 256 * 128, BF16: 128 * 128 + 1280 });
			});

			it("still counts those names without a quantization_config", () => {
				const parameterCount = computeNumOfParamsByDtypeSingleFile({
					"model.layers.0.mlp.experts.w1_weight_scale": tensor("BF16", [4, 8]),
				});
				assert.deepStrictEqual(parameterCount, { BF16: 32 });
			});
		});

		it("ignores fp6, which is stored in native F6_* dtypes rather than packed", () => {
			// A 6-bit width in an 8-bit container has no reference implementation, so claiming any
			// packing for it would be a guess.
			assert.strictEqual(getQuantizationMultiplier(EXPERT, "U8", { quant_method: "fp8" }, "fp6"), 1);
			assert.strictEqual(getQuantizationMultiplier(EXPERT, "F6_E2M3", { quant_method: "fp8" }, "fp6"), 1);
		});
	});

	describe("globMatch", () => {
		it("exact match when no wildcard", () => {
			assert.strictEqual(globMatch("foo", "foo"), true);
			assert.strictEqual(globMatch("foo", "foobar"), false);
			assert.strictEqual(globMatch("foo", "xfoo"), false);
			assert.strictEqual(globMatch("foo", "xfoox"), false);
		});

		it("single leading wildcard (*.ext)", () => {
			assert.strictEqual(globMatch("*.txt", "file.txt"), true);
			assert.strictEqual(globMatch("*.txt", ".txt"), true);
			assert.strictEqual(globMatch("*.txt", "file.txt.bak"), false);
			assert.strictEqual(globMatch("*.txt", "txt"), false);
		});

		it("single trailing wildcard (prefix.*)", () => {
			assert.strictEqual(globMatch("model.*", "model.bin"), true);
			assert.strictEqual(globMatch("model.*", "model."), true);
			assert.strictEqual(globMatch("model.*", "my_model.bin"), false);
		});

		it("wildcard on both sides (*mid*)", () => {
			assert.strictEqual(globMatch("*layer*", "model.layer.weight"), true);
			assert.strictEqual(globMatch("*layer*", "layer"), true);
			assert.strictEqual(globMatch("*layer*", "no_match"), false);
		});

		it("multiple wildcards", () => {
			assert.strictEqual(globMatch("a*b*c", "abc"), true);
			assert.strictEqual(globMatch("a*b*c", "aXXbYYc"), true);
			assert.strictEqual(globMatch("a*b*c", "aXXbYY"), false);
			assert.strictEqual(globMatch("a*b*c", "XXbYYc"), false);
		});

		it("wildcard-only pattern matches anything", () => {
			assert.strictEqual(globMatch("*", "anything"), true);
			assert.strictEqual(globMatch("*", ""), true);
		});

		it("typical quantization config patterns", () => {
			assert.strictEqual(globMatch("lm_head", "lm_head"), true);
			assert.strictEqual(globMatch("lm_head", "model.lm_head"), false);
			assert.strictEqual(globMatch("*lm_head*", "model.lm_head.weight"), true);
		});

		it("bare module names match via substring in isQuantizedTensor context", () => {
			// globMatch itself is a strict glob matcher — no wildcard means exact match
			assert.strictEqual(globMatch("lm_head", "model.lm_head.weight"), false);
			// But isQuantizedTensor uses substring matching for bare names (no *)
			// to match Python transformers behavior. See isQuantizedTensor tests below.
		});
	});

	describe("isQuantizedTensor", () => {
		const makeConfig = (modules: string[]) => ({
			quant_method: "bitsandbytes" as const,
			modules_to_not_convert: modules,
		});

		it("returns false when no quantization config", () => {
			assert.strictEqual(isQuantizedTensor("model.layer.weight", undefined), false);
		});

		it("returns true when modules_to_not_convert is empty", () => {
			assert.strictEqual(isQuantizedTensor("model.layer.weight", makeConfig([])), true);
		});

		it("bare module name excludes tensors containing that substring (Python compat)", () => {
			const config = makeConfig(["lm_head"]);
			assert.strictEqual(isQuantizedTensor("model.lm_head.weight", config), false);
			assert.strictEqual(isQuantizedTensor("lm_head", config), false);
			assert.strictEqual(isQuantizedTensor("lm_head.weight", config), false);
			assert.strictEqual(isQuantizedTensor("model.embed_tokens.weight", config), true);
		});

		it("glob pattern with wildcards uses globMatch", () => {
			const config = makeConfig(["*lm_head*"]);
			assert.strictEqual(isQuantizedTensor("model.lm_head.weight", config), false);
			assert.strictEqual(isQuantizedTensor("model.embed_tokens.weight", config), true);
		});

		it("honours the compressed-tensors `ignore` list", () => {
			const quantConfig = {
				quant_method: "compressed-tensors",
				format: "mxfp4-pack-quantized",
				ignore: ["re:.*self_attn.*", "re:.*lm_head.*"],
			};
			assert.strictEqual(isQuantizedTensor("model.layers.0.self_attn.q_proj.weight", quantConfig), false);
			assert.strictEqual(isQuantizedTensor("model.lm_head.weight", quantConfig), false);
			assert.strictEqual(isQuantizedTensor("model.layers.0.mlp.experts.0.weight", quantConfig), true);
		});

		it("multiple exclusion patterns", () => {
			const config = makeConfig(["lm_head", "embed_tokens"]);
			assert.strictEqual(isQuantizedTensor("model.lm_head.weight", config), false);
			assert.strictEqual(isQuantizedTensor("model.embed_tokens.weight", config), false);
			assert.strictEqual(isQuantizedTensor("model.layers.0.self_attn.q_proj.weight", config), true);
		});
	});

	describe("matchesCompressedTensorsTarget", () => {
		it("exact module name match", () => {
			assert.strictEqual(
				matchesCompressedTensorsTarget("model.language_model.embed_tokens", "model.language_model.embed_tokens"),
				true,
			);
			assert.strictEqual(
				matchesCompressedTensorsTarget(
					"model.language_model.embed_tokens",
					"model.language_model.embed_tokens_per_layer",
				),
				false,
			);
		});

		it("class-name targets do not match module names", () => {
			assert.strictEqual(matchesCompressedTensorsTarget("Linear", "model.layers.0.mlp.down_proj"), false);
		});

		it("re: targets with .* wildcard and $ anchor", () => {
			assert.strictEqual(matchesCompressedTensorsTarget("re:.*lm_head$", "model.lm_head"), true);
			assert.strictEqual(matchesCompressedTensorsTarget("re:.*lm_head$", "model.lm_head.weight"), false);
			assert.strictEqual(matchesCompressedTensorsTarget("re:.*lm_head$", "lm_head"), true);
		});

		it("re: targets are anchored at the start, open-ended without $", () => {
			assert.strictEqual(matchesCompressedTensorsTarget("re:model\\.layers.*", "model.layers.0.mlp.gate_proj"), true);
			assert.strictEqual(matchesCompressedTensorsTarget("re:model\\.layers.*", "lm.model.layers.0"), false);
			assert.strictEqual(matchesCompressedTensorsTarget("re:^model\\.layers.*", "model.layers.0"), true);
		});

		it("re: targets with unsupported regex syntax never match", () => {
			assert.strictEqual(
				matchesCompressedTensorsTarget("re:.*mlp\\.(gate|up)_proj.*", "model.layers.0.mlp.gate_proj"),
				false,
			);
			assert.strictEqual(matchesCompressedTensorsTarget("re:(a+)+$", "aaaaaaaaaaaaaaaaaaaaab"), false);
		});
	});

	it("fetch info for moonshotai/Kimi-K2.5 (large index file >20MB)", async () => {
		// This model has a ~23.5MB index file due to having many experts
		const parse = await parseSafetensorsMetadata({
			repo: "moonshotai/Kimi-K2.5",
			revision: "2426b45b6af0da48d0dcce71bbce6225e5c73adc",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 64);
		// `weight_scale` (BF16, group_size 32 -> ~31.7B of them) and `weight_shape` (I32 bookkeeping)
		// are quantization metadata, not parameters, so they are excluded — as GPTQ/AWQ `scales`
		// already were. This lowers the previously reported total by ~3%.
		assert.deepStrictEqual(parse.parameterCount, { F32: 23_040, I32: 1_014_686_023_680, BF16: 12_193_329_648 });
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 1_026_879_376_368);
	});

	it("counts mxfp4-pack-quantized compressed-tensors weights packed in U8 (moonshotai/Kimi-K3)", async () => {
		// compressed-tensors + `format: "mxfp4-pack-quantized"`, 4-bit weights two-per-byte in U8.
		// Previously the U8 weights got multiplier 1 and the U8 `weight_scale` tensors were counted,
		// reporting 1.50T instead of 2.78T.
		const parse = await parseSafetensorsMetadata({
			repo: "moonshotai/Kimi-K3",
			revision: "9f62e4e9fffbd0a83ddd60e1c209d828994b3569",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 96);
		assert.deepStrictEqual(parse.parameterCount, {
			F32: 11_122_432,
			BF16: 57_179_884_544,
			U8: 2_722_740_830_208, // 1_361_370_415_104 packed bytes x 2
		});
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 2_779_931_837_184);
	});

	it("counts fp4 experts declared via expert_dtype outside quantization_config (deepseek-ai/DeepSeek-V4-Pro)", async () => {
		// `quant_method: "fp8"` for attention, but `expert_dtype: "fp4"` for the experts, which are
		// packed two-per-byte in I8 and dominate the count. Previously reported 0.86T instead of 1.60T,
		// because the I8 experts got multiplier 1 and the F8_E8M0 block scales were counted as params.
		const parse = await parseSafetensorsMetadata({
			repo: "deepseek-ai/DeepSeek-V4-Pro",
			revision: "b5968e9190ef611bbf34a7229255be88a0e937c1",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.deepStrictEqual(parse.parameterCount, {
			BF16: 2_816_899_328,
			I64: 2_327_040,
			F32: 87_776_414,
			F8_E4M3: 23_169_335_296, // fp8 weights: one value per byte, no packing
			I8: 1_572_763_336_704, // 786_381_668_352 packed bytes x 2
		});
		assert.deepStrictEqual(sum(Object.values(parse.parameterCount)), 1_598_839_674_782);
		// the F8_E8M0 block scales (49_150_268_416) must not appear at all
		assert.strictEqual(parse.parameterCount["F8_E8M0"], undefined);
	});

	it("counts fp4 experts declared inside quantization_config (deepseek-ai/DeepSeek-V4.1-Flash)", async () => {
		// V4.1 moved expert_dtype into quantization_config. Ignoring it counted the packed I8
		// expert weights once per byte, reporting 484.620B instead of 763.205B for the checkpoint.
		// The card's 552B is the backbone (551.566B), excluding Engram (196.929B), DSpark
		// draft weights (14.225B), and the vision encoder/projector (0.485B).
		const parse = await parseSafetensorsMetadata({
			repo: "deepseek-ai/DeepSeek-V4.1-Flash",
			revision: "df42c109f1defefcbfcedbe7d905718a12266e40",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 48);
		assert.deepStrictEqual(
			parse.headers["model-00003-of-00048.safetensors"]["layers.0.ffn.experts.0.w1.weight"].shape,
			[2304, 2560],
		);
		assert.deepStrictEqual(parse.parameterCount, {
			BF16: 1_976_441_856,
			F32: 42_307_282,
			F8_E4M3: 204_015_223_296,
			I8: 557_171_343_360, // 278_585_671_680 packed bytes x 2
		});
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 763_205_315_794);
		// The Engram tables are exactly the `engram_num_embeddings` x `engram_head_dim` of the config.
		// Without them and the DSpark draft model, 552.366B remain: the card's 552B.
		assert.deepStrictEqual(parse.parameterCountByComponent, { engram: 196_613_849_600, dspark: 14_225_362_530 });
		// The MoE split leaves out the Engram tables and the DSpark draft model with its experts.
		assert.deepStrictEqual(parse.moe, {
			numExperts: 384,
			topK: 6,
			perExpert: 1_415_577_600,
			alwaysActive: 8_784_305_264,
			active: 17_277_770_864,
			hasSharedExpert: true,
		});
	});

	it("reports the n-gram embedding table and MTP head (Qwen/Qwen4-35B-A3B)", async () => {
		// The checkpoint holds 56.823B parameters for a model named 35B: 20.480B are the n-gram
		// embedding table (`ngram_vocab_size_base` 10M x `ple_embed_dim` 2048 in the config) and
		// 0.859B the MTP head, which leaves 35.484B.
		const parse = await parseSafetensorsMetadata({
			repo: "Qwen/Qwen4-35B-A3B",
			revision: "849378c8db0d4537b7c6731738147378729d8920",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 56_823_261_843);
		assert.deepStrictEqual(parse.parameterCountByComponent, { ngram: 20_480_458_752, mtp: 858_624_768 });
		// The MoE split leaves out the n-gram table and the MTP head with its experts.
		assert.deepStrictEqual(parse.moe, {
			numExperts: 256,
			topK: 8,
			perExpert: 125_829_120,
			alwaysActive: 3_271_923_603,
			active: 4_278_556_563,
			hasSharedExpert: true,
		});
	});

	it("reports the Engram tables and DFly draft model (tencent/Hy4-flash)", async () => {
		// The config declares 5 DFly layers (`dfly_num_hidden_layers`), stored as `model.dfly_layers.0` to `.4`.
		const parse = await parseSafetensorsMetadata({
			repo: "tencent/Hy4-flash",
			revision: "1e3e4005da28b6ef7f53c1298b09c8e00bfc659e",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 220_251_201_958);
		assert.deepStrictEqual(parse.parameterCountByComponent, { engram: 63_360_615_936, dfly: 845_686_433 });
	});

	it("reports the MTP module stored as an extra layer (deepseek-ai/DeepSeek-V3)", async () => {
		// The model card: "The total size of DeepSeek-V3 models on HuggingFace is 685B, which includes
		// 671B of the Main Model weights and 14B of the Multi-Token Prediction (MTP) Module weights."
		// The config declares 61 layers (0 to 60) and 1 MTP module, which is `model.layers.61`:
		// 684.490B - 13.463B = 671.026B.
		const parse = await parseSafetensorsMetadata({
			repo: "deepseek-ai/DeepSeek-V3",
			revision: "e815299b0bcbac849fa540c768ef21845365c9eb",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 684_489_845_504);
		assert.deepStrictEqual(parse.parameterCountByComponent, { mtp: 13_463_426_304 });
		// The card's 37B activated parameters, without the MTP module.
		assert.deepStrictEqual(parse.moe, {
			numExperts: 256,
			topK: 8,
			perExpert: 2_554_331_136,
			alwaysActive: 17_117_648_384,
			active: 37_552_297_472,
			hasSharedExpert: true,
		});
	});

	it("counts mxfp4 experts declared as store_dtype (XiaomiMiMo/MiMo-V2.6-Flash-RL)", async () => {
		// `quant_method: "fp8"` with `store_dtype: "mxfp4"`: the routed experts are packed two per U8
		// byte. Counting them once per byte reported 159.359B for a 309B model. The corrected total is
		// exactly what this parser counts for XiaomiMiMo/MiMo-V2.5, the same weights stored as unpacked
		// fp8: its F8_E4M3 count equals the F8_E4M3 plus unpacked U8 counts here.
		const parse = await parseSafetensorsMetadata({
			repo: "XiaomiMiMo/MiMo-V2.6-Flash-RL",
			revision: "3b38d063180c3e4aed9691fdc735f3d10b266ee4",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 65);
		// hidden_size 4096 packed into 2048 bytes per row
		assert.deepStrictEqual(
			parse.headers["model_pp0_ep0_shard0.safetensors"]["model.layers.1.mlp.experts.0.gate_proj.weight"].shape,
			[2048, 2048],
		);
		assert.deepStrictEqual(parse.parameterCount, {
			F32: 12_032,
			BF16: 4_101_308_032,
			F8_E4M3: 3_859_808_256,
			U8: 302_795_194_368, // 151_397_597_184 packed bytes x 2
		});
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 310_756_322_688);
	});

	it("counts modelopt MIXED_PRECISION NVFP4 weights packed in U8 (nvidia/Qwen3.6-35B-A3B-NVFP4)", async () => {
		// `quant_method: "modelopt"` with `quant_algo: "MIXED_PRECISION"`: `quantized_layers` marks the
		// MoE experts and shared experts W4A16_NVFP4, packed two per U8 byte, and the attention
		// projections FP8. Counting the U8 bytes once each reported 19_528_501_104 for a 35B model.
		const parse = await parseSafetensorsMetadata({
			repo: "nvidia/Qwen3.6-35B-A3B-NVFP4",
			revision: "1355db6a052410cfd62085d94b58866fd0f2c3c5",
			computeParametersCount: true,
		});

		assert(parse.sharded);
		assert.strictEqual(Object.keys(parse.headers).length, 3);
		const shard = parse.headers["model-00001-of-00003.safetensors"];
		// NVFP4 expert: moe_intermediate_size 512 packed into 256 bytes per row
		assert.deepStrictEqual(shard["model.language_model.layers.0.mlp.experts.0.down_proj.weight"].shape, [2048, 256]);
		// FP8 layer: one value per byte, left unpacked
		assert.strictEqual(shard["model.language_model.layers.3.self_attn.q_proj.weight"].dtype, "F8_E4M3");
		assert.deepStrictEqual(parse.parameterCount, {
			BF16: 1_825_916_784,
			F8_E4M3: 1_279_262_720,
			U8: 32_846_643_200, // 16_423_321_600 packed bytes x 2
		});
		// exactly the unquantized Qwen/Qwen3.6-35B-A3B parameter count
		assert.strictEqual(sum(Object.values(parse.parameterCount)), 35_951_822_704);
	});
});

describe("assertSafeShardFilename", () => {
	it("accepts plain relative filenames", () => {
		for (const filename of [
			"model-00001-of-00002.safetensors",
			"unet/diffusion_pytorch_model.safetensors",
			"sub.dir/model..safetensors",
			"model with spaces.safetensors",
		]) {
			expect(() => assertSafeShardFilename(filename)).not.toThrow();
		}
	});

	it("rejects literal traversal and absolute / remote paths", () => {
		for (const filename of [
			"",
			"../victim/private/resolve/main/model.safetensors",
			"./model.safetensors",
			"/etc/passwd",
			"https://evil.example/model.safetensors",
			"//evil.example/model.safetensors",
			"..\\model.safetensors",
		]) {
			expect(() => assertSafeShardFilename(filename)).toThrow(SafetensorParseError);
		}
	});

	it("rejects percent-encoded dot segments, which the URL parser normalizes after the check", () => {
		for (const filename of [
			"%2e%2e/%2e%2e/victim/private/resolve/main/model.safetensors",
			"%2E%2E/model.safetensors",
			".%2e/model.safetensors",
			"%2e/model.safetensors",
			"%252e%252e/model.safetensors",
			"https%3A%2F%2Fevil.example/model.safetensors",
		]) {
			expect(() => assertSafeShardFilename(filename)).toThrow(SafetensorParseError);
		}
	});

	it("really would have escaped the repo without the check", () => {
		const evil = "%2e%2e/%2e%2e/%2e%2e/%2e%2e/victim/private/resolve/main/model.safetensors";
		expect(new URL(`https://hub.example/org/mine/resolve/main/${evil}`).href).toBe(
			"https://hub.example/victim/private/resolve/main/model.safetensors",
		);
		expect(() => assertSafeShardFilename(evil)).toThrow(SafetensorParseError);
	});

	it("encodes each path segment separately", () => {
		expect(encodeShardFilename("unet/model 1.safetensors")).toBe("unet/model%201.safetensors");
		expect(encodeShardFilename("model-00001-of-00002.safetensors")).toBe("model-00001-of-00002.safetensors");
	});

	it("requests shards with their path encoded exactly once", async () => {
		const index = new TextEncoder().encode(
			JSON.stringify({ weight_map: { "model.embed.weight": "sub dir/model 1.safetensors" } }),
		);
		const urls: string[] = [];
		const fetchIndex = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			urls.push(url);
			if (!url.endsWith(".index.json")) {
				return new Response(null, { status: 404, headers: { "X-Error-Code": "EntryNotFound" } });
			}
			const range = new Headers(init?.headers).get("range");
			const [start, end] = (range ?? `bytes=0-${index.length - 1}`).slice("bytes=".length).split("-").map(Number);
			const last = Math.min(end, index.length - 1);
			return new Response(index.slice(start, last + 1), {
				status: 206,
				headers: { "content-range": `bytes ${start}-${last}/${index.length}`, etag: '"hermetic-test-file"' },
			});
		}) as typeof fetch;

		await parseSafetensorsMetadata({
			repo: "some-user/some-model",
			path: "model.safetensors.index.json",
			fetch: fetchIndex,
		}).catch(() => undefined);

		assert.include(urls, "https://huggingface.co/some-user/some-model/resolve/main/sub%20dir/model%201.safetensors");
	});
});
