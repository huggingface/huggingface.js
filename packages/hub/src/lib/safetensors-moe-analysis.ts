import type { TensorInfo, TensorName } from "./parse-safetensors-metadata";

export interface MoeConfigFields {
	/** Common across Mixtral, Qwen2/3-MoE, Llama4, GPT-OSS, … */
	num_experts_per_tok?: number;
	/** Alternative spelling used by some checkpoints. */
	num_experts_per_token?: number;
	/** Switch Transformers spelling. */
	num_selected_experts?: number;
	num_local_experts?: number;
	num_experts?: number;
	/** DeepSeek family. */
	n_routed_experts?: number;
	/** Ernie 4.5 / DBRX spellings. */
	moe_k?: number;
	moe_top_k?: number;
	moe_num_experts?: number;
	/** Gemma 4 spelling, with `num_experts`. */
	top_k_experts?: number;
	/** Shared-expert aliases used by DeepSeek, Qwen, and Ernie families. */
	n_shared_experts?: number;
	num_shared_experts?: number;
	moe_num_shared_experts?: number;
}

export interface MoeModelConfig extends MoeConfigFields {
	text_config?: MoeConfigFields;
	/** DBRX stores its MoE dimensions in this nested object. */
	ffn_config?: MoeConfigFields;
}

/**
 * Active-parameter breakdown for Mixture-of-Experts models.
 *
 * For MoE models, only `topK` of `numExperts` routed experts run per token, so the
 * usable ("active") parameter count is much smaller than the total stored on disk.
 * `active = alwaysActive + topK * perExpert`. Counts use the same logical-parameter
 * rules as `parameterCount`: packed weights are expanded and quantization bookkeeping
 * tensors are excluded. The parts in `parameterCountByComponent` (MTP heads, lookup tables...)
 * are left out, so `alwaysActive + numExperts * perExpert` can be less than `parameterCount`.
 */
export interface MoeInfo {
	numExperts: number;
	topK: number;
	/** Average parameter count per routed expert (= sum-of-routed / numExperts). */
	perExpert: number;
	/** Everything that runs on every token: embeddings, attention, norms, lm_head, router, shared experts, … */
	alwaysActive: number;
	/** alwaysActive + topK * perExpert */
	active: number;
	/** True when the model has a dense shared-expert MLP alongside routed experts (DeepSeek, Qwen-MoE, Command-A, …). */
	hasSharedExpert: boolean;
}

function isPositiveSafeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function getMoeConfig(
	config: MoeModelConfig | null,
): Pick<MoeInfo, "topK" | "numExperts" | "hasSharedExpert"> | undefined {
	if (!config) {
		return undefined;
	}
	const sources = [config, config.text_config, config.ffn_config].filter((source) => source !== undefined);
	for (const source of sources) {
		const topK = [
			source.num_experts_per_tok,
			source.num_experts_per_token,
			source.num_selected_experts,
			source.moe_k,
			source.moe_top_k,
			source.top_k_experts,
		].find(isPositiveSafeInteger);
		const numExperts = [
			source.num_local_experts,
			source.num_experts,
			source.n_routed_experts,
			source.moe_num_experts,
		].find(isPositiveSafeInteger);
		const hasSharedExpert = [source.n_shared_experts, source.num_shared_experts, source.moe_num_shared_experts].some(
			isPositiveSafeInteger,
		);
		// Both values come from one config object: mixing a partial multimodal root config with
		// unrelated `text_config` fields can manufacture a plausible but false pair.
		if (topK !== undefined && numExperts !== undefined && topK <= numExperts) {
			return { topK, numExperts, hasSharedExpert };
		}
	}
	return undefined;
}

/** `…experts.{j}.…` (Mixtral, Qwen-MoE, …) or `…experts.expert_{j}.…` (Switch Transformers). */
function getPerExpertIndex(name: string): number | null {
	const match = /\.experts\.(?:expert_)?(\d+)\./.exec(name);
	return match ? Number(match[1]) : null;
}

function isRoutedExpertTensor(name: string, info: TensorInfo, numExperts: number, expertIndex: number | null): boolean {
	if (!name.includes(".experts.") || name.includes("shared_expert")) {
		return false;
	}
	if (expertIndex !== null) {
		return true;
	}
	// Stacked layouts use names such as `gate_up_proj`, `down_proj_blocks` or `weight_packed`:
	// the leading dimension, rather than a suffix allowlist, identifies them.
	if (info.shape[0] === numExperts) {
		return true;
	}
	// DBRX flattens the expert and intermediate dimensions into the leading dimension.
	return /\.experts\.mlp\.(?:w1|v1|w2)(?:\.|$)/.test(name) && info.shape[0] % numExperts === 0;
}

/**
 * Splits the parser's per-tensor logical counts into routed experts and everything else.
 * Returns `undefined` when the config isn't MoE or the tensors don't match a known expert layout.
 */
export function computeMoeInfo(
	tensorCounts: Iterable<[TensorName, TensorInfo, number]>,
	config: MoeModelConfig | null,
): MoeInfo | undefined {
	const moeConfig = getMoeConfig(config);
	if (!moeConfig) {
		return undefined;
	}

	let total = 0;
	let routedExpert = 0;
	let hasSharedExpert = moeConfig.hasSharedExpert;
	let hasStackedExperts = false;
	const perExpertIndices = new Set<number>();

	for (const [name, info, count] of tensorCounts) {
		const expertIndex = getPerExpertIndex(name);
		if (expertIndex !== null && (!Number.isSafeInteger(expertIndex) || expertIndex >= moeConfig.numExperts)) {
			// A tensor/config mismatch means dividing by the configured expert count is unsafe.
			return undefined;
		}
		total += count;
		if (isRoutedExpertTensor(name, info, moeConfig.numExperts, expertIndex)) {
			routedExpert += count;
			if (expertIndex === null) {
				hasStackedExperts = true;
			} else {
				perExpertIndices.add(expertIndex);
			}
		} else if (name.includes("shared_expert")) {
			hasSharedExpert = true;
		}
	}

	if (routedExpert === 0) {
		return undefined;
	}
	if (!hasStackedExperts && perExpertIndices.size !== moeConfig.numExperts) {
		// A partial expert set can't produce a model-level average per expert.
		return undefined;
	}

	const perExpert = routedExpert / moeConfig.numExperts;
	const alwaysActive = total - routedExpert;
	return {
		numExperts: moeConfig.numExperts,
		topK: moeConfig.topK,
		perExpert,
		alwaysActive,
		active: alwaysActive + moeConfig.topK * perExpert,
		hasSharedExpert,
	};
}
