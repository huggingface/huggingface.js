import { assert, describe, it } from "vitest";

import type { MoeModelConfig } from "./safetensors-moe-analysis";
import { computeMoeInfo } from "./safetensors-moe-analysis";
import type { TensorInfo } from "./parse-safetensors-metadata";

const f32 = (size: number): TensorInfo => ({ dtype: "F32", shape: [size], data_offsets: [0, 0] });

describe("computeMoeInfo", () => {
	const stacked: Array<[string, TensorInfo, number]> = [
		["model.embed_tokens.weight", f32(20), 20],
		["model.layers.0.mlp.experts.weight", { dtype: "F32", shape: [4, 10], data_offsets: [0, 0] }, 40],
	];
	const analyzeStacked = (config: unknown) => computeMoeInfo(stacked, config as MoeModelConfig);

	it("requires a coherent pair of positive integer config values", () => {
		assert.strictEqual(analyzeStacked({ num_experts_per_tok: 1, text_config: { num_local_experts: 4 } }), undefined);
		assert.strictEqual(analyzeStacked({ num_experts_per_tok: 2, num_local_experts: 4.5 }), undefined);
		assert.deepStrictEqual(
			analyzeStacked({
				num_experts_per_tok: "invalid",
				num_local_experts: 4,
				text_config: { num_experts_per_tok: 2, num_local_experts: 4 },
			}),
			{
				numExperts: 4,
				topK: 2,
				perExpert: 10,
				alwaysActive: 20,
				active: 40,
				hasSharedExpert: false,
			},
		);
		assert.strictEqual(analyzeStacked({ num_selected_experts: 1, num_experts: 4 })?.active, 30);
		assert.strictEqual(analyzeStacked({ ffn_config: { moe_top_k: 2, moe_num_experts: 4 } })?.active, 40);
	});

	it("requires a complete, in-range per-expert tensor set", () => {
		const analyzeExpertIds = (expertIds: number[]) =>
			computeMoeInfo(
				[
					["model.embed_tokens.weight", f32(11), 11],
					["model.layers.0.mlp.router.weight", f32(4), 4],
					["model.layers.0.mlp.shared_expert.weight", f32(7), 7],
					["model.layers.0.mlp.shared_experts.weight", f32(5), 5],
					...expertIds.map((id): [string, TensorInfo, number] => [
						`model.layers.0.mlp.experts.${id}.weight`,
						f32(6),
						6,
					]),
				],
				{ num_experts_per_tok: 2, num_local_experts: 4 },
			);

		assert.deepStrictEqual(analyzeExpertIds([0, 1, 2, 3]), {
			numExperts: 4,
			topK: 2,
			perExpert: 6,
			alwaysActive: 27,
			active: 39,
			hasSharedExpert: true,
		});
		assert.strictEqual(analyzeExpertIds([0, 1, 2]), undefined);
		assert.strictEqual(analyzeExpertIds([0, 1, 2, 4]), undefined);
	});
});
