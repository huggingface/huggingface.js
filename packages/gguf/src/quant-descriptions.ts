import { GGMLQuantizationType } from "./types";

export const GGUF_QUANT_DESCRIPTIONS: Record<GGMLQuantizationType, { txt: string; src_url?: string }> = {
	[GGMLQuantizationType.F32]: {
		txt: "32-bit standard IEEE 754 single-precision floating-point number.",
		src_url: "https://en.wikipedia.org/wiki/Single-precision_floating-point_format",
	},
	[GGMLQuantizationType.F16]: {
		txt: "16-bit standard IEEE 754 half-precision floating-point number.",
		src_url: "https://en.wikipedia.org/wiki/Half-precision_floating-point_format",
	},
	[GGMLQuantizationType.Q8_0]: {
		txt: "8-bit round-to-nearest quantization (q). Each block has 32 weights. Weight formula: w = q * block_scale. Legacy quantization method (not used widely as of today).",
		src_url: "https://github.com/huggingface/huggingface.js/pull/615#discussion_r1557654249",
	},
	[GGMLQuantizationType.Q8_1]: {
		txt: "8-bit round-to-nearest quantization (q). Each block has 32 weights. Weight formula: w = q * block_scale + block_minimum. Legacy quantization method (not used widely as of today).",
		src_url: "https://github.com/huggingface/huggingface.js/pull/615#discussion_r1557682290",
	},
	[GGMLQuantizationType.Q8_K]: {
		txt: `8-bit quantization (q). Each block has 256 weights. Only used for quantizing intermediate results. All 2-6 bit dot products are implemented for this quantization type. Weight formula: w = q * block_scale.`,
		src_url: "https://github.com/ggerganov/llama.cpp/pull/1684#issue-1739619305",
	},
	[GGMLQuantizationType.Q6_K]: {
		txt: `6-bit quantization (q). Super-blocks with 16 blocks, each block has 16 weights. Weight formula: w = q * block_scale(8-bit), resulting in 6.5625 bits-per-weight.`,
		src_url: "https://github.com/ggerganov/llama.cpp/pull/1684#issue-1739619305",
	},
	[GGMLQuantizationType.Q5_0]: {
		txt: "5-bit round-to-nearest quantization (q). Each block has 32 weights. Weight formula: w = q * block_scale. Legacy quantization method (not used widely as of today).",
		src_url: "https://github.com/huggingface/huggingface.js/pull/615#discussion_r1557654249",
	},
	[GGMLQuantizationType.Q5_1]: {
		txt: "5-bit round-to-nearest quantization (q). Each block has 32 weights. Weight formula: w = q * block_scale + block_minimum. Legacy quantization method (not used widely as of today).",
		src_url: "https://github.com/huggingface/huggingface.js/pull/615#discussion_r1557682290",
	},
	[GGMLQuantizationType.Q5_K]: {
		txt: `5-bit quantization (q). Super-blocks with 8 blocks, each block has 32 weights. Weight formula: w = q * block_scale(6-bit) + block_min(6-bit), resulting in 5.5 bits-per-weight.`,
		src_url: "https://github.com/ggerganov/llama.cpp/pull/1684#issue-1739619305",
	},
	[GGMLQuantizationType.Q4_0]: {
		txt: "4-bit round-to-nearest quantization (q). Each block has 32 weights. Weight formula: w = q * block_scale. Legacy quantization method (not used widely as of today).",
		src_url: "https://github.com/huggingface/huggingface.js/pull/615#discussion_r1557654249",
	},
	[GGMLQuantizationType.Q4_1]: {
		txt: "4-bit round-to-nearest quantization (q). Each block has 32 weights. Weight formula: w = q * block_scale + block_minimum. Legacy quantization method (not used widely as of today).",
		src_url: "https://github.com/huggingface/huggingface.js/pull/615#discussion_r1557682290",
	},
	[GGMLQuantizationType.Q4_K]: {
		txt: `4-bit quantization (q). Super-blocks with 8 blocks, each block has 32 weights. Weight formula: w = q * block_scale(6-bit) + block_min(6-bit), resulting in 4.5 bits-per-weight.`,
		src_url: "https://github.com/ggerganov/llama.cpp/pull/1684#issue-1739619305",
	},
	[GGMLQuantizationType.Q3_K]: {
		txt: `3-bit quantization (q). Super-blocks with 16 blocks, each block has 16 weights. Weight formula: w = q * block_scale(6-bit), resulting. 3.4375 bits-per-weight.`,
		src_url: "https://github.com/ggerganov/llama.cpp/pull/1684#issue-1739619305",
	},
	[GGMLQuantizationType.Q2_K]: {
		txt: `2-bit quantization (q). Super-blocks with 16 blocks, each block has 16 weight. Weight formula: w = q * block_scale(4-bit) + block_min(4-bit), resulting in 2.625 bits-per-weight.`,
		src_url: "https://github.com/ggerganov/llama.cpp/pull/1684#issue-1739619305",
	},
	[GGMLQuantizationType.IQ4_XS]: {
		txt: "4-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 4.25 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ3_S]: {
		txt: "3-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 3.44 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ3_XXS]: {
		txt: "3-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 3.06 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ2_S]: {
		txt: "2-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 2.5 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ2_XS]: {
		txt: "2-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 2.31 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ2_XXS]: {
		txt: "2-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 2.06 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ1_S]: {
		txt: "1-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 1.56 bits-per-weight.",
		src_url:
			"https://huggingface.co/CISCai/OpenCodeInterpreter-DS-6.7B-SOTA-GGUF/blob/main/README.md?code=true#L59-L70",
	},
	[GGMLQuantizationType.IQ4_NL]: {
		txt: "4-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix.",
		src_url: "https://github.com/ggerganov/llama.cpp/pull/5590",
	},
	[GGMLQuantizationType.I8]: {
		txt: "8-bit fixed-width integer number.",
		src_url: "https://github.com/ggerganov/llama.cpp/pull/6045",
	},
	[GGMLQuantizationType.I16]: {
		txt: "16-bit fixed-width integer number.",
		src_url: "https://github.com/ggerganov/llama.cpp/pull/6045",
	},
	[GGMLQuantizationType.I32]: {
		txt: "32-bit fixed-width integer number.",
		src_url: "https://github.com/ggerganov/llama.cpp/pull/6045",
	},
	[GGMLQuantizationType.I64]: {
		txt: "64-bit fixed-width integer number.",
		src_url: "https://github.com/ggerganov/llama.cpp/pull/6062",
	},
	[GGMLQuantizationType.F64]: {
		txt: "64-bit standard IEEE 754 double-precision floating-point number.",
		src_url: "https://en.wikipedia.org/wiki/Double-precision_floating-point_format",
	},
	[GGMLQuantizationType.IQ1_M]: {
		txt: "1-bit quantization (q). Super-blocks with 256 weights. Weight w is obtained using super_block_scale & importance matrix, resulting in 1.75 bits-per-weight.",
		src_url: "https://github.com/ggerganov/llama.cpp/pull/6302",
	},
	[GGMLQuantizationType.BF16]: {
		txt: "16-bit shortened version of the 32-bit IEEE 754 single-precision floating-point number.",
		src_url: "https://en.wikipedia.org/wiki/Bfloat16_floating-point_format",
	},
	[GGMLQuantizationType.TQ1_0]: {
		txt: "Ternary quantization.",
		src_url: "https://github.com/ggml-org/llama.cpp/pull/8151",
	},
	[GGMLQuantizationType.TQ2_0]: {
		txt: "Ternary quantization.",
		src_url: "https://github.com/ggml-org/llama.cpp/pull/8151",
	},
	[GGMLQuantizationType.MXFP4]: {
		txt: "4-bit Microscaling Block Floating Point.",
		src_url: "https://github.com/ggml-org/llama.cpp/pull/15091",
	},
	[GGMLQuantizationType.NVFP4]: {
		txt: "4-bit Microscaling Block Floating Point with global scale.",
		src_url: "https://github.com/ggml-org/llama.cpp/pull/19769",
	},
	[GGMLQuantizationType.Q1_0]: {
		txt: "1-bit quantization with fp16 block scale. Each block has 128 weights, where 0 represents -block_scale and 1 represents +block_scale.",
		src_url: "https://github.com/ggml-org/llama.cpp/pull/21273",
	},
	[GGMLQuantizationType.Q2_0]: {
		txt: "2-bit quantization with fp16 block scale. Each block has 64 weights, where {0, 1, 2, 3} represents {-1, 0, +1, +2} * block_scale, resulting in 2.25 bits-per-weight.",
		src_url: "https://github.com/ggml-org/llama.cpp/pull/24448",
	},
	[GGMLQuantizationType.F8_E4M3]: {
		txt: "8-bit standard OCP-FP8 floating-point number with 1 sign bit, 4 exponent bits and 3 significand bits.",
		src_url: "https://en.wikipedia.org/wiki/FP8",
	},
};

export interface GGMLQuantTypeSize {
	blockSize: number;
	typeSize: number;
}

const QK_K = 256;
const calcBPW = (blockSize: number, typeSize: number) => {
	return (typeSize * 8) / blockSize;
};

// copied from https://github.com/ggml-org/llama.cpp/tree/master/gguf-py/gguf/constants.py
export const GGML_QUANT_TYPE_SIZES: Record<GGMLQuantizationType, GGMLQuantTypeSize> = {
	[GGMLQuantizationType.F32]: { blockSize: 1, typeSize: 4 },
	[GGMLQuantizationType.F16]: { blockSize: 1, typeSize: 2 },
	[GGMLQuantizationType.Q4_0]: { blockSize: 32, typeSize: 2 + 16 },
	[GGMLQuantizationType.Q4_1]: { blockSize: 32, typeSize: 2 + 2 + 16 },
	[GGMLQuantizationType.Q5_0]: { blockSize: 32, typeSize: 2 + 4 + 16 },
	[GGMLQuantizationType.Q5_1]: { blockSize: 32, typeSize: 2 + 2 + 4 + 16 },
	[GGMLQuantizationType.Q8_0]: { blockSize: 32, typeSize: 2 + 32 },
	[GGMLQuantizationType.Q8_1]: { blockSize: 32, typeSize: 2 + 2 + 32 },
	[GGMLQuantizationType.Q2_K]: { blockSize: 256, typeSize: 2 + 2 + QK_K / 16 + QK_K / 4 },
	[GGMLQuantizationType.Q3_K]: { blockSize: 256, typeSize: 2 + QK_K / 4 + QK_K / 8 + 12 },
	[GGMLQuantizationType.Q4_K]: { blockSize: 256, typeSize: 2 + 2 + QK_K / 2 + 12 },
	[GGMLQuantizationType.Q5_K]: { blockSize: 256, typeSize: 2 + 2 + QK_K / 2 + QK_K / 8 + 12 },
	[GGMLQuantizationType.Q6_K]: { blockSize: 256, typeSize: 2 + QK_K / 2 + QK_K / 4 + QK_K / 16 },
	[GGMLQuantizationType.Q8_K]: { blockSize: 256, typeSize: 4 + QK_K + QK_K / 8 },
	[GGMLQuantizationType.IQ2_XXS]: { blockSize: 256, typeSize: 2 + QK_K / 4 },
	[GGMLQuantizationType.IQ2_XS]: { blockSize: 256, typeSize: 2 + QK_K / 4 + QK_K / 32 },
	[GGMLQuantizationType.IQ3_XXS]: { blockSize: 256, typeSize: 2 + QK_K / 4 + QK_K / 8 },
	[GGMLQuantizationType.IQ1_S]: { blockSize: 256, typeSize: 2 + QK_K / 8 + QK_K / 16 },
	[GGMLQuantizationType.IQ4_NL]: { blockSize: 32, typeSize: 2 + 16 },
	[GGMLQuantizationType.IQ3_S]: { blockSize: 256, typeSize: 2 + QK_K / 4 + QK_K / 8 + QK_K / 32 + 4 },
	[GGMLQuantizationType.IQ2_S]: { blockSize: 256, typeSize: 2 + QK_K / 4 + QK_K / 16 },
	[GGMLQuantizationType.IQ4_XS]: { blockSize: 256, typeSize: 2 + 2 + QK_K / 2 + QK_K / 64 },
	[GGMLQuantizationType.I8]: { blockSize: 1, typeSize: 1 },
	[GGMLQuantizationType.I16]: { blockSize: 1, typeSize: 2 },
	[GGMLQuantizationType.I32]: { blockSize: 1, typeSize: 4 },
	[GGMLQuantizationType.I64]: { blockSize: 1, typeSize: 8 },
	[GGMLQuantizationType.F64]: { blockSize: 1, typeSize: 8 },
	[GGMLQuantizationType.IQ1_M]: { blockSize: 256, typeSize: QK_K / 8 + QK_K / 16 + QK_K / 32 },
	[GGMLQuantizationType.BF16]: { blockSize: 1, typeSize: 2 },
	[GGMLQuantizationType.TQ1_0]: { blockSize: 256, typeSize: 2 + 4 * 13 },
	[GGMLQuantizationType.TQ2_0]: { blockSize: 256, typeSize: 2 + 64 },
	[GGMLQuantizationType.MXFP4]: { blockSize: 32, typeSize: 1 + 16 },
	[GGMLQuantizationType.NVFP4]: { blockSize: 64, typeSize: 4 + 32 },
	[GGMLQuantizationType.Q1_0]: { blockSize: 128, typeSize: 2 + 16 },
	[GGMLQuantizationType.Q2_0]: { blockSize: 64, typeSize: 2 + 16 },
	[GGMLQuantizationType.F8_E4M3]: { blockSize: 1, typeSize: 1 },
};

// map quantization type to element size in bits per weight (example: Q4_K -> 4.5 bpw)
export const GGML_QUANT_SIZES: Record<GGMLQuantizationType, number> = Object.fromEntries(
	Object.entries(GGML_QUANT_TYPE_SIZES).map(([key, { blockSize, typeSize }]) => [
		Number(key),
		calcBPW(blockSize, typeSize),
	]),
) as Record<GGMLQuantizationType, number>;
