import type { TensorInfo, TensorName } from "./parse-safetensors-metadata";

export interface MoeConfigFields {
	hidden_size?: number;
	routed_expert_hidden_size?: number;
	moe_latent_size?: number;
	moe_intermediate_size?: number;
	intermediate_size?: number;
	moe_intermediate_size_per_layer?: Record<string, number>;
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
): (Pick<MoeInfo, "topK" | "numExperts" | "hasSharedExpert"> & { projectionSize?: number }) | undefined {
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
			// Latent MoEs project into a smaller space before routing.
			const width = [source.routed_expert_hidden_size, source.moe_latent_size, source.hidden_size].find(
				isPositiveSafeInteger,
			);
			const inner = [source.moe_intermediate_size, source.intermediate_size].find(isPositiveSafeInteger);
			const projectionSize = width && inner && !source.moe_intermediate_size_per_layer ? width * inner : undefined;
			return { topK, numExperts, hasSharedExpert, projectionSize };
		}
	}
	return undefined;
}

/** `experts.{j}.`, or `experts.expert_{j}.` (Switch Transformers) */
function getPerExpertIndex(name: string): number | null {
	const match = /\.experts\.(?:expert_)?(\d+)\./.exec(name);
	return match ? Number(match[1]) : null;
}

function hasExpertAxis(name: string, info: TensorInfo, numExperts: number): boolean {
	if (name.includes(".switch_mlp.")) {
		return info.shape.length === 3 && info.shape[0] === numExperts;
	}
	// Stacked experts are recognized by their leading dimension, not their name.
	if (info.shape[0] === numExperts) {
		return true;
	}
	// DBRX flattens experts and intermediate size into the leading dimension.
	return /\.experts\.mlp\.(?:w1|v1|w2)(?:\.|$)/.test(name) && info.shape[0] % numExperts === 0;
}

// MTP heads the config doesn't declare (Qwen3-Next, MiMo) still sit in a named module.
function isUndeclaredMtpTensor(name: string): boolean {
	return /(?:^|\.)(?:mtp|mtp_module|mtp_layers)\./.test(name);
}

// The caller removed recognized components. Any remaining draft head or
// lookup table would be charged to every token.
function isUnresolvedAuxiliaryTensor(name: string): boolean {
	return (
		/(?:^|\.)dfly_layers\./.test(name) ||
		/^(?:model\.)?(?:language_model\.)?layers\.\d+\.enorm\./.test(name) ||
		/(?:^|\.)(?:ngram_embeddings?|engram\.(?:embed|embedding|table)|engram_layer\.multi_head_embedding)\./.test(name)
	);
}

/** Fused gate/up projections contain two matrices. */
function getProjectionMatrixCount(name: string): 1 | 2 | undefined {
	const projection = /\.(w[123]|w13|(?:gate_up|gate|up|down)_proj)(?:[._]weight)?(?:_packed|_blocks)?$/.exec(name)?.[1];
	if (!projection) {
		return undefined;
	}
	return projection === "gate_up_proj" || projection === "w13" ? 2 : 1;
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
	const perExpertCounts = new Map<number, number>();
	const { projectionSize, numExperts } = moeConfig;

	for (const [name, info, count] of tensorCounts) {
		if (isUndeclaredMtpTensor(name)) {
			continue;
		}
		if (isUnresolvedAuxiliaryTensor(name)) {
			return undefined;
		}
		total += count;
		if (name.includes("shared_expert")) {
			hasSharedExpert = true;
			continue;
		}
		if (!name.includes(".experts.") && !name.includes(".switch_mlp.")) {
			continue;
		}
		const expertIndex = getPerExpertIndex(name);
		if (expertIndex !== null && (!Number.isSafeInteger(expertIndex) || expertIndex >= numExperts)) {
			// An expert index past the config's count: the split would be wrong.
			return undefined;
		}
		// A projection with the wrong expert axis must not fall through to alwaysActive.
		const matrices = getProjectionMatrixCount(name);
		if (expertIndex === null && !hasExpertAxis(name, info, numExperts)) {
			if (matrices) {
				return undefined;
			}
			continue;
		}
		// Compare logical counts after unpacking.
		if (matrices && projectionSize && count !== projectionSize * matrices * (expertIndex === null ? numExperts : 1)) {
			return undefined;
		}
		routedExpert += count;
		if (expertIndex !== null) {
			perExpertCounts.set(expertIndex, (perExpertCounts.get(expertIndex) ?? 0) + count);
		}
	}

	if (routedExpert === 0 || routedExpert % numExperts !== 0) {
		return undefined;
	}
	if (
		perExpertCounts.size > 0 &&
		(perExpertCounts.size !== numExperts || new Set(perExpertCounts.values()).size !== 1)
	) {
		// A partial or uneven expert set cannot give a reliable per-expert count.
		return undefined;
	}

	const perExpert = routedExpert / numExperts;
	const alwaysActive = total - routedExpert;
	return {
		numExperts,
		topK: moeConfig.topK,
		perExpert,
		alwaysActive,
		active: alwaysActive + moeConfig.topK * perExpert,
		hasSharedExpert,
	};
}
