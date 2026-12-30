import type { ModelConfig, QuantizationConfig, SafetensorsFileHeader, TensorInfo } from "./parse-safetensors-metadata";

/**
 * Formats where a multiplier on the storage dtype alone cannot recover the
 * logical matrix. A zero entry marks bookkeeping. Keep ordinary checkpoints
 * on the single-pass path and look up siblings across shard boundaries.
 */
export function packedTensorCounts(
	headers: SafetensorsFileHeader[],
	quant: QuantizationConfig | undefined,
	config?: ModelConfig | null,
): Map<string, number> | undefined {
	const fitq =
		quant?.quant_method === "fitq" &&
		quant.tile_order === "input_major" &&
		typeof quant.version === "string" &&
		quant.version.startsWith("2.");
	const exl3 = quant?.quant_method === "exl3";
	const trellis = config?.omlx_oqh?.tensors;
	const dory = config?.model_type === "dory2" && config.per_tensor_quantization?.allocation;
	const puli = config?.model_type === "puli";
	const int8Table = config?.engram_is_int8 === true;
	if (!fitq && !exl3 && !trellis && !dory && !puli && !int8Table) {
		return;
	}

	const tensors = new Map<string, TensorInfo>();
	for (const header of headers) {
		for (const name of Object.keys(header)) {
			if (name !== "__metadata__") {
				tensors.set(name, header[name]);
			}
		}
	}
	const counts = new Map<string, number>();
	for (const [name, { dtype, shape }] of tensors) {
		const prefix = name.slice(0, name.lastIndexOf(".") + 1);
		const suffix = name.slice(prefix.length);
		const sibling = (key: string) => tensors.get(prefix + key);
		const record = (size: number, ...aux: string[]) => {
			if (!Number.isSafeInteger(size) || size <= 0) {
				return;
			}
			counts.set(name, size);
			for (const key of aux) {
				counts.set(prefix + key, 0);
			}
		};
		if (fitq) {
			// FITQ v2 stores 16x16 matrix tiles. The last axis is the
			// encoded stream, whose length varies with the bit rate.
			if (dtype === "U32" && suffix === "streams") {
				if (shape.length === 3 && shape[2] > 0 && sibling("s_row")?.shape[0] === shape[1] * 16) {
					record(shape[0] * shape[1] * 256, "s_row", "out_signs");
				} else if (shape.length === 2 && name.endsWith(".engram.embed.weight.streams")) {
					// Row-packed tables have no tile axes.
					const width = config?.text_config?.engram_head_dim ?? config?.engram_head_dim;
					if (
						width &&
						Number.isSafeInteger(width) &&
						width <= shape[1] * 32 &&
						sibling("scales")?.shape[0] === shape[0]
					) {
						record(shape[0] * width, "scales");
					}
				}
			} else if (dtype === "U8" && suffix === "q" && shape.length === 2) {
				record(shape[0] * shape[1], "s_row", "scales", "out_signs");
			} else if (name.startsWith("__fitq_") || (dtype === "U32" && suffix === "signs")) {
				counts.set(name, 0);
			} else if (
				dtype === "U8" &&
				/^mtp_layers\.\d+\.experts\.\d+\.w[12]\.weight$/.test(name) &&
				shape.length === 2 &&
				sibling("weight_scale")?.shape[0] === shape[0] &&
				sibling("weight_scale")?.shape[1] === shape[1] / 16
			) {
				// NemoChonk preserves the original packed MTP experts.
				record(shape[0] * shape[1] * 2);
			}
		} else if (exl3 && suffix === "trellis" && dtype === "I16" && shape.length === 3 && shape[2] > 0) {
			if (sibling("suh")?.shape[0] === shape[0] * 16 && sibling("svh")?.shape[0] === shape[1] * 16) {
				record(shape[0] * shape[1] * 256, "suh", "svh", "mul1");
			}
		} else if (trellis && suffix === "tq_words" && dtype === "U32" && shape.length >= 2) {
			const code = trellis[prefix.slice(0, -1)]?.code;
			if (typeof code === "string" && /^t[2-8](?:p5)?$/.test(code)) {
				const bits = Number(code.slice(1).replace("p", "."));
				if (!Number.isInteger((shape[shape.length - 1] * 32) / bits)) {
					continue;
				}
				record((shape.reduce((a, b) => a * b, 1) * 32) / bits, "tq_isign", "tq_osign", "tq_rscale");
			}
		} else if (dory && suffix === "weight" && shape.length === 2) {
			// Dory mixes NVFP4 (16 values per FP8 scale) and MXFP8 (32 per byte scale).
			const scale = sibling("weight_scale");
			if (scale?.shape[0] === shape[0]) {
				if (dtype === "U8" && scale.dtype === "F8_E4M3" && shape[1] === scale.shape[1] * 8) {
					record(shape[0] * shape[1] * 2, "weight_scale");
				}
				if (dtype === "F8_E4M3" && scale.dtype === "U8" && shape[1] === scale.shape[1] * 32) {
					record(shape[0] * shape[1], "weight_scale");
				}
			}
		} else if (puli && suffix === "q" && (dtype === "U8" || dtype === "I8")) {
			// A diagonal entry per input, one group of scales per output row.
			const diagonal = sibling("d");
			const scales = sibling("s");
			if (diagonal?.shape.length === 1 && scales?.shape.length === 2) {
				const size = diagonal.shape[0] * scales.shape[0];
				const bytes = shape.reduce((a, b) => a * b, 1);
				if (size >= bytes && size <= bytes * 8) {
					record(size, "d", "s", "r", "g");
				}
			}
		} else if (int8Table && name === "engram.table.weight" && dtype === "I8" && shape.length === 2) {
			counts.set("engram.table_scales", 0);
		}
	}
	return counts;
}
