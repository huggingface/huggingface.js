import type { TensorInfo, TensorName } from "./parse-safetensors-metadata";

export interface MoeConfigFields {
	model_type?: string;
	/** Mixtral, Qwen-MoE, Llama 4, GPT-OSS... */
	num_experts_per_tok?: number;
	/** Alternative spelling */
	num_experts_per_token?: number;
	/** Switch Transformers */
	num_selected_experts?: number;
	num_local_experts?: number;
	num_experts?: number;
	/** DeepSeek */
	n_routed_experts?: number;
	/** ERNIE 4.5, DBRX */
	moe_k?: number;
	moe_top_k?: number;
	moe_num_experts?: number;
	/** Gemma 4 */
	top_k_experts?: number;
	/** Shared experts (DeepSeek, Qwen, ERNIE) */
	n_shared_experts?: number;
	num_shared_experts?: number;
	moe_num_shared_experts?: number;
}

export interface MoeModelConfig extends MoeConfigFields {
	text_config?: MoeConfigFields;
	/** DBRX */
	ffn_config?: MoeConfigFields;
	llm_config?: MoeConfigFields;
	arch_config?: { moe_config?: { num_experts?: number; top_k?: number; num_heads?: number } };
}

/**
 * MoE active parameters, counted with the `parameterCount` rules. The parts in
 * `parameterCountByComponent` (MTP heads, lookup tables...) are left out.
 */
export interface MoeInfo {
	numExperts: number;
	topK: number;
	/** Routed expert parameters / numExperts */
	perExpert: number;
	/** Everything but the routed experts: embeddings, attention, router, shared experts... */
	alwaysActive: number;
	/** alwaysActive + topK * perExpert */
	active: number;
	/** A shared expert runs beside the routed ones (DeepSeek, Qwen-MoE, Command-A...) */
	hasSharedExpert: boolean;
}

function isPositiveSafeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function getMoeConfig(
	config: MoeModelConfig | null,
): (Pick<MoeInfo, "topK" | "numExperts" | "hasSharedExpert"> & { headCount?: number }) | undefined {
	if (!config) {
		return undefined;
	}
	const sources = [config, config.text_config, config.ffn_config, config.llm_config].filter((source) => source != null);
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
		// Both from one config: mixing the root and `text_config` can make a false pair.
		if (topK !== undefined && numExperts !== undefined && topK <= numExperts) {
			return { topK, numExperts, hasSharedExpert };
		}
	}
	const heads = config.arch_config?.moe_config;
	if (
		config.model_type === "magi2" &&
		isPositiveSafeInteger(heads?.num_experts) &&
		isPositiveSafeInteger(heads.top_k) &&
		heads.top_k <= heads.num_experts &&
		isPositiveSafeInteger(heads.num_heads)
	) {
		// Each head routes independently. perExpert sums one slot across all heads.
		return { numExperts: heads.num_experts, topK: heads.top_k, hasSharedExpert: false, headCount: heads.num_heads };
	}
	return undefined;
}

/** `experts.{j}.`, or `experts.expert_{j}.` (Switch Transformers) */
function getPerExpertIndex(name: string): number | null {
	const match = /\.experts\.(?:expert_)?(\d+)\./.exec(name);
	return match ? Number(match[1]) : null;
}

function isRoutedExpertTensor(name: string, info: TensorInfo, numExperts: number, expertIndex: number | null): boolean {
	if (name.includes("shared_expert")) {
		return false;
	}
	if (info.shape[0] === numExperts) {
		if (
			info.shape.length === 3 &&
			(name.includes(".switch_mlp.") ||
				/\.mlp\.w_(?:down|gate_up)$/.test(name) ||
				/\.feed_forward\.(?:up_proj|down_proj)$/.test(name))
		) {
			return true;
		}
		if (info.shape.length === 2 && name.endsWith(".feed_forward.expert_output_norm.scale")) {
			return true;
		}
	}
	if (!name.includes(".experts.")) {
		return false;
	}
	if (expertIndex !== null) {
		return true;
	}
	// Stacked experts are recognized by their leading dimension, not their name.
	if (info.shape[0] === numExperts) {
		return true;
	}
	// DBRX flattens experts and intermediate size into the leading dimension.
	return /\.experts\.mlp\.(?:w1|v1|w2)(?:\.|$)/.test(name) && info.shape[0] % numExperts === 0;
}

/** Splits per-tensor counts into routed experts and the rest; `undefined` if no known MoE layout. */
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
	const { headCount } = moeConfig;
	const headParts = new Map<string, { gate_up: number; down: number }>();

	for (const [name, info, count] of tensorCounts) {
		const expertIndex = getPerExpertIndex(name);
		if (expertIndex !== null && (!Number.isSafeInteger(expertIndex) || expertIndex >= moeConfig.numExperts)) {
			// An expert index past the config's count: the split would be wrong.
			return undefined;
		}
		total += count;
		const part = headCount && /^(.*\.moe_mlp)\.W_(gate_up|down)\.part_\d+\.qweight$/.exec(name);
		if (part && info.shape.length === 3) {
			const layer = headParts.get(part[1]) ?? { gate_up: 0, down: 0 };
			layer[part[2] === "gate_up" ? "gate_up" : "down"] += info.shape[0];
			headParts.set(part[1], layer);
			routedExpert += count;
			hasStackedExperts = true;
		} else if (isRoutedExpertTensor(name, info, moeConfig.numExperts, expertIndex)) {
			routedExpert += count;
			if (expertIndex === null) {
				hasStackedExperts = true;
			} else {
				perExpertIndices.add(expertIndex);
			}
		} else if (
			name.includes("shared_expert") ||
			/\.(?:feed_forward|mlp)\.shared_(?:gate_up|up|down)_proj(?:\.|$)/.test(name)
		) {
			hasSharedExpert = true;
		}
	}

	if (headCount) {
		const expected = headCount * moeConfig.numExperts;
		for (const { gate_up, down } of headParts.values()) {
			if (gate_up !== expected || down !== expected) {
				return undefined;
			}
		}
	}
	if (routedExpert === 0) {
		return undefined;
	}
	if (!hasStackedExperts && perExpertIndices.size !== moeConfig.numExperts) {
		// A partial expert set can't give a per-expert average.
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
