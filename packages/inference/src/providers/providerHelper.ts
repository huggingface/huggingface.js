import type {
	AudioClassificationInput,
	AudioClassificationOutput,
	AutomaticSpeechRecognitionInput,
	AutomaticSpeechRecognitionOutput,
	ChatCompletionInput,
	ChatCompletionOutput,
	DocumentQuestionAnsweringInput,
	DocumentQuestionAnsweringOutput,
	FeatureExtractionInput,
	FeatureExtractionOutput,
	FillMaskInput,
	FillMaskOutput,
	ImageClassificationInput,
	ImageClassificationOutput,
	ImageSegmentationInput,
	ImageSegmentationOutput,
	ImageToImageInput,
	ImageToTextInput,
	ImageToTextOutput,
	ImageToVideoInput,
	ImageTextToImageInput,
	ImageTextToVideoInput,
	ObjectDetectionInput,
	ObjectDetectionOutput,
	QuestionAnsweringInput,
	QuestionAnsweringOutput,
	SentenceSimilarityInput,
	SentenceSimilarityOutput,
	TextRankingInput,
	TextRankingOutput,
	SummarizationInput,
	SummarizationOutput,
	TableQuestionAnsweringInput,
	TableQuestionAnsweringOutput,
	TextClassificationOutput,
	TextGenerationInput,
	TextGenerationOutput,
	TextToImageInput,
	TextToSpeechInput,
	TextToVideoInput,
	TokenClassificationInput,
	TokenClassificationOutput,
	TranslationInput,
	TranslationOutput,
	VisualQuestionAnsweringInput,
	VisualQuestionAnsweringOutput,
	ZeroShotClassificationInput,
	ZeroShotClassificationOutput,
	ZeroShotImageClassificationInput,
	ZeroShotImageClassificationOutput,
} from "@huggingface/tasks";
import { HF_ROUTER_URL } from "../config.js";
import {
	InferenceClientInputError,
	InferenceClientProviderOutputError,
	InferenceClientRoutingError,
} from "../errors.js";
import type { AudioToAudioArgs, AudioToAudioOutput } from "../tasks/audio/audioToAudio.js";
import type {
	BaseArgs,
	BodyParams,
	HeaderParams,
	InferenceProvider,
	OutputType,
	RequestArgs,
	UrlParams,
} from "../types.js";
import { toArray } from "../utils/toArray.js";
import { omit } from "../utils/omit.js";
import type { ImageToImageArgs } from "../tasks/cv/imageToImage.js";
import type { AutomaticSpeechRecognitionArgs } from "../tasks/audio/automaticSpeechRecognition.js";
import type { ImageToVideoArgs } from "../tasks/cv/imageToVideo.js";
import type { ImageTextToImageArgs } from "../tasks/cv/imageTextToImage.js";
import type { ImageTextToVideoArgs } from "../tasks/cv/imageTextToVideo.js";
import type { ImageSegmentationArgs } from "../tasks/cv/imageSegmentation.js";
import type { ImageToTextArgs } from "../tasks/cv/imageToText.js";

/**
 * Base class for task-specific provider helpers
 */
export abstract class TaskProviderHelper {
	constructor(
		readonly provider: InferenceProvider,
		protected baseUrl: string,
		readonly clientSideRoutingOnly: boolean = false,
	) {}

	/**
	 * Return the response in the expected format.
	 * Needs to be implemented in the subclasses.
	 */
	abstract getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: OutputType,
		signal?: AbortSignal,
	): Promise<unknown>;

	/**
	 * Prepare the route for the request
	 * Needs to be implemented in the subclasses.
	 */
	abstract makeRoute(params: UrlParams): string;
	/**
	 * Prepare the payload for the request
	 * Needs to be implemented in the subclasses.
	 */
	abstract preparePayload(params: BodyParams): unknown;

	/**
	 * Prepare the base URL for the request
	 */
	makeBaseUrl(params: UrlParams): string {
		return params.authMethod !== "provider-key" ? `${HF_ROUTER_URL}/${this.provider}` : this.baseUrl;
	}

	/**
	 * Prepare the body for the request
	 */
	makeBody(params: BodyParams): BodyInit {
		if ("data" in params.args && !!params.args.data) {
			return params.args.data as BodyInit;
		}
		return JSON.stringify(this.preparePayload(params));
	}

	/**
	 * Prepare the URL for the request
	 */
	makeUrl(params: UrlParams): string {
		const baseUrl = this.makeBaseUrl(params);
		const route = this.makeRoute(params).replace(/^\/+/, "");
		if (params.urlTransform) {
			return params.urlTransform(`${baseUrl}/${route}`);
		}
		return `${baseUrl}/${route}`;
	}

	/**
	 * Prepare the headers for the request
	 */
	prepareHeaders(params: HeaderParams, isBinary: boolean): Record<string, string> {
		const headers: Record<string, string> = {};
		if (params.authMethod !== "none") {
			headers["Authorization"] = `Bearer ${params.accessToken}`;
		}
		if (!isBinary) {
			headers["Content-Type"] = "application/json";
		}
		return headers;
	}
}

// PER-TASK PROVIDER HELPER INTERFACES

// CV Tasks
export interface TextToImageTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: OutputType,
		signal?: AbortSignal,
	): Promise<string | Blob | Record<string, unknown>>;
	preparePayload(params: BodyParams<TextToImageInput & BaseArgs>): Record<string, unknown>;
}

export interface TextToVideoTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: Record<string, string>,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<TextToVideoInput & BaseArgs>): Record<string, unknown>;
}

export interface ImageToImageTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<ImageToImageInput & BaseArgs>): Record<string, unknown>;
	preparePayloadAsync(args: ImageToImageArgs): Promise<RequestArgs>;
}

export interface ImageToVideoTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<ImageToVideoInput & BaseArgs>): Record<string, unknown>;
	preparePayloadAsync(args: ImageToVideoArgs): Promise<RequestArgs>;
}

export interface ImageTextToImageTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<ImageTextToImageInput & BaseArgs>): Record<string, unknown>;
	preparePayloadAsync(args: ImageTextToImageArgs): Promise<RequestArgs>;
}

export interface ImageTextToVideoTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<ImageTextToVideoInput & BaseArgs>): Record<string, unknown>;
	preparePayloadAsync(args: ImageTextToVideoArgs): Promise<RequestArgs>;
}

export interface ImageSegmentationTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<ImageSegmentationOutput>;
	preparePayload(params: BodyParams<ImageSegmentationInput & BaseArgs>): Record<string, unknown> | BodyInit;
	preparePayloadAsync(args: ImageSegmentationArgs): Promise<RequestArgs>;
}

export interface ImageClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<ImageClassificationOutput>;
	preparePayload(params: BodyParams<ImageClassificationInput & BaseArgs>): Record<string, unknown> | BodyInit;
}

export interface ObjectDetectionTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<ObjectDetectionOutput>;
	preparePayload(params: BodyParams<ObjectDetectionInput & BaseArgs>): Record<string, unknown> | BodyInit;
}

export interface ImageToTextTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<ImageToTextOutput>;
	preparePayload(params: BodyParams<ImageToTextInput & BaseArgs>): Record<string, unknown> | BodyInit;
	preparePayloadAsync(args: ImageToTextArgs, signal?: AbortSignal): Promise<RequestArgs>;
}

export interface ZeroShotImageClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<ZeroShotImageClassificationOutput>;
	preparePayload(params: BodyParams<ZeroShotImageClassificationInput & BaseArgs>): Record<string, unknown> | BodyInit;
}

// NLP Tasks
export interface TextGenerationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<TextGenerationOutput>;
	preparePayload(params: BodyParams<TextGenerationInput & BaseArgs>): Record<string, unknown>;
}

export interface ConversationalTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<ChatCompletionOutput>;
	preparePayload(params: BodyParams<ChatCompletionInput & BaseArgs>): Record<string, unknown>;
}

export interface TextClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<TextClassificationOutput>;
	preparePayload(params: BodyParams<ZeroShotClassificationInput & BaseArgs>): Record<string, unknown>;
}

export interface QuestionAnsweringTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<QuestionAnsweringOutput[number]>;
	preparePayload(params: BodyParams<QuestionAnsweringInput & BaseArgs>): Record<string, unknown>;
}

export interface FillMaskTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<FillMaskOutput>;
	preparePayload(params: BodyParams<FillMaskInput & BaseArgs>): Record<string, unknown>;
}

export interface ZeroShotClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<ZeroShotClassificationOutput>;
	preparePayload(params: BodyParams<ZeroShotClassificationInput & BaseArgs>): Record<string, unknown>;
}

export interface TextRankingTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<TextRankingOutput>;
	preparePayload(params: BodyParams<TextRankingInput & BaseArgs>): Record<string, unknown>;
}

export interface SentenceSimilarityTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<SentenceSimilarityOutput>;
	preparePayload(params: BodyParams<SentenceSimilarityInput & BaseArgs>): Record<string, unknown>;
}

export interface TableQuestionAnsweringTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<TableQuestionAnsweringOutput[number]>;
	preparePayload(params: BodyParams<TableQuestionAnsweringInput & BaseArgs>): Record<string, unknown>;
}

export interface TokenClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<TokenClassificationOutput>;
	preparePayload(params: BodyParams<TokenClassificationInput & BaseArgs>): Record<string, unknown>;
}

export interface TranslationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<TranslationOutput>;
	preparePayload(params: BodyParams<TranslationInput & BaseArgs>): Record<string, unknown>;
}

export interface SummarizationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<SummarizationOutput>;
	preparePayload(params: BodyParams<SummarizationInput & BaseArgs>): Record<string, unknown>;
}

// Audio Tasks
export interface TextToSpeechTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<TextToSpeechInput & BaseArgs>): Record<string, unknown>;
}

export interface TextToAudioTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob>;
	preparePayload(params: BodyParams<Record<string, unknown> & BaseArgs>): Record<string, unknown>;
}

export interface AudioToAudioTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<AudioToAudioOutput[]>;
	preparePayload(
		params: BodyParams<BaseArgs & { inputs: Blob } & Record<string, unknown>>,
	): Record<string, unknown> | BodyInit;
	preparePayloadAsync(args: AudioToAudioArgs): Promise<RequestArgs>;
}
export interface AutomaticSpeechRecognitionTaskHelper {
	getResponse(
		response: unknown,
		url?: string,
		headers?: HeadersInit,
		outputType?: undefined,
		signal?: AbortSignal,
	): Promise<AutomaticSpeechRecognitionOutput>;
	preparePayload(params: BodyParams<AutomaticSpeechRecognitionInput & BaseArgs>): Record<string, unknown> | BodyInit;
	preparePayloadAsync(args: AutomaticSpeechRecognitionArgs): Promise<RequestArgs>;
}

export interface AudioClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<AudioClassificationOutput>;
	preparePayload(params: BodyParams<AudioClassificationInput & BaseArgs>): Record<string, unknown> | BodyInit;
}

// Multimodal Tasks
export interface DocumentQuestionAnsweringTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<DocumentQuestionAnsweringOutput[number]>;
	preparePayload(params: BodyParams<DocumentQuestionAnsweringInput & BaseArgs>): Record<string, unknown> | BodyInit;
}

export interface FeatureExtractionTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<FeatureExtractionOutput>;
	preparePayload(params: BodyParams<FeatureExtractionInput & BaseArgs>): Record<string, unknown>;
}

export interface VisualQuestionAnsweringTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<VisualQuestionAnsweringOutput[number]>;
	preparePayload(params: BodyParams<VisualQuestionAnsweringInput & BaseArgs>): Record<string, unknown> | BodyInit;
}

export interface TabularClassificationTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<number[]>;
	preparePayload(
		params: BodyParams<BaseArgs & { inputs: { data: Record<string, string[]> } } & Record<string, unknown>>,
	): Record<string, unknown> | BodyInit;
}

export interface TabularRegressionTaskHelper {
	getResponse(response: unknown, url?: string, headers?: HeadersInit): Promise<number[]>;
	preparePayload(
		params: BodyParams<BaseArgs & { inputs: { data: Record<string, string[]> } } & Record<string, unknown>>,
	): Record<string, unknown> | BodyInit;
}

// BASE IMPLEMENTATIONS FOR COMMON PATTERNS

export class BaseConversationalTask extends TaskProviderHelper implements ConversationalTaskHelper {
	constructor(provider: InferenceProvider, baseUrl: string, clientSideRoutingOnly: boolean = false) {
		super(provider, baseUrl, clientSideRoutingOnly);
	}

	makeRoute(): string {
		return "v1/chat/completions";
	}

	preparePayload(params: BodyParams): Record<string, unknown> {
		/// `model` is serialized first so that a router/proxy can resolve the target provider from a
		/// small prefix of the request body instead of buffering the whole payload — `messages` can
		/// hold megabytes of base64-encoded images.
		/// `params.args` also carries the caller-supplied `model` (possibly with a `:provider` routing
		/// suffix), which must not take precedence over the resolved provider model id: omit it.
		return {
			model: params.model,
			...omit(params.args, "model"),
		};
	}

	async getResponse(response: ChatCompletionOutput): Promise<ChatCompletionOutput> {
		if (
			typeof response === "object" &&
			Array.isArray(response?.choices) &&
			typeof response?.created === "number" &&
			typeof response?.id === "string" &&
			typeof response?.model === "string" &&
			/// Some providers do not output a system_fingerprint
			(response.system_fingerprint === undefined ||
				response.system_fingerprint === null ||
				typeof response.system_fingerprint === "string") &&
			typeof response?.usage === "object"
		) {
			return response;
		}

		throw new InferenceClientProviderOutputError("Expected ChatCompletionOutput");
	}
}

export class BaseTextGenerationTask extends TaskProviderHelper implements TextGenerationTaskHelper {
	constructor(provider: InferenceProvider, baseUrl: string, clientSideRoutingOnly: boolean = false) {
		super(provider, baseUrl, clientSideRoutingOnly);
	}

	preparePayload(params: BodyParams): Record<string, unknown> {
		return {
			...params.args,
			model: params.model,
		};
	}

	makeRoute(): string {
		return "v1/completions";
	}

	async getResponse(response: unknown): Promise<TextGenerationOutput> {
		const res = toArray(response);
		if (
			Array.isArray(res) &&
			res.length > 0 &&
			res.every(
				(x): x is { generated_text: string } =>
					typeof x === "object" && !!x && "generated_text" in x && typeof x.generated_text === "string",
			)
		) {
			return res[0];
		}

		throw new InferenceClientProviderOutputError("Expected Array<{generated_text: string}>");
	}
}

export class AutoRouterConversationalTask extends BaseConversationalTask {
	constructor() {
		super("auto" as InferenceProvider, "https://router.huggingface.co");
	}

	override makeBaseUrl(params: UrlParams): string {
		if (params.authMethod !== "hf-token") {
			throw new InferenceClientRoutingError("Cannot select auto-router when using non-Hugging Face API key.");
		}
		return this.baseUrl;
	}
}

const AUDIO_MIME_TO_EXT: Record<string, string> = {
	"audio/wav": "wav",
	"audio/x-wav": "wav",
	"audio/wave": "wav",
	"audio/mpeg": "mp3",
	"audio/mp3": "mp3",
	"audio/mp4": "mp4",
	"audio/m4a": "m4a",
	"audio/x-m4a": "m4a",
	"audio/flac": "flac",
	"audio/x-flac": "flac",
	"audio/ogg": "ogg",
	"audio/webm": "webm",
};

function mimeTypeToExtension(mimeType: string | undefined): string {
	if (!mimeType) {
		return "wav";
	}
	// Strip MIME parameters (e.g. `audio/webm;codecs=opus`) before lookup.
	const baseType = mimeType.split(";")[0].trim().toLowerCase();
	return AUDIO_MIME_TO_EXT[baseType] ?? "wav";
}

interface OpenAICompatibleTranscriptionResponse {
	text: string;
	segments?: Array<{ start: number; end: number; text: string }>;
}

interface OpenAICompatibleEmbeddingsResponse {
	data: Array<{ embedding: number[]; index: number; object: string }>;
}

/**
 * OpenAI-compatible text-to-speech (`/v1/audio/speech`)
 */
export class BaseTextToSpeechTask extends TaskProviderHelper implements TextToSpeechTaskHelper {
	makeRoute(): string {
		return "v1/audio/speech";
	}

	preparePayload(params: BodyParams): Record<string, unknown> {
		// `model` is applied last so caller parameters cannot override the mapped provider model.
		// `voice` is model-specific and optional; we pass it through untouched and let the API
		// surface a clear error when a model requires one.
		return {
			...omit(params.args, ["inputs", "parameters"]),
			...(params.args.parameters as Record<string, unknown> | undefined),
			input: params.args.inputs,
			model: params.model,
		};
	}

	async getResponse(response: Blob): Promise<Blob> {
		if (response instanceof Blob) {
			return response;
		}
		throw new InferenceClientProviderOutputError(
			`Received malformed response from ${this.provider} text-to-speech API: ${JSON.stringify(response)}`,
		);
	}
}

/**
 * OpenAI-compatible transcription (`/v1/audio/transcriptions`), sent as multipart/form-data
 */
export class BaseAutomaticSpeechRecognitionTask
	extends TaskProviderHelper
	implements AutomaticSpeechRecognitionTaskHelper
{
	makeRoute(): string {
		return "v1/audio/transcriptions";
	}

	preparePayload(params: BodyParams): Record<string, unknown> {
		return {
			...omit(params.args, ["inputs", "parameters", "data"]),
			...(params.args.parameters as Record<string, unknown> | undefined),
			model: params.model,
		};
	}

	override makeBody(params: BodyParams): BodyInit {
		const audio = params.args.data;
		const formData = new FormData();
		if (audio instanceof Blob) {
			formData.append("file", audio, `audio.${mimeTypeToExtension(audio.type)}`);
		} else {
			throw new InferenceClientInputError(`${this.provider} automatic-speech-recognition expects a Blob audio input.`);
		}

		const fields = this.preparePayload(params);
		for (const [key, value] of Object.entries(fields)) {
			if (value === undefined || value === null) {
				continue;
			}
			if (typeof value === "string") {
				formData.append(key, value);
			} else if (typeof value === "number" || typeof value === "boolean") {
				formData.append(key, String(value));
			} else {
				formData.append(key, JSON.stringify(value));
			}
		}

		return formData;
	}

	async preparePayloadAsync(args: AutomaticSpeechRecognitionArgs): Promise<RequestArgs> {
		const audio: unknown = "data" in args ? args.data : args.inputs;
		let data: Blob;
		if (audio instanceof Blob) {
			data = audio;
		} else if (audio instanceof ArrayBuffer) {
			data = new Blob([audio]);
		} else {
			throw new InferenceClientInputError(
				`${this.provider} automatic-speech-recognition expects a Blob or ArrayBuffer audio input.`,
			);
		}

		return {
			...("data" in args ? omit(args, "data") : omit(args, "inputs")),
			data,
		} as RequestArgs;
	}

	async getResponse(response: OpenAICompatibleTranscriptionResponse): Promise<AutomaticSpeechRecognitionOutput> {
		if (typeof response === "object" && response !== null && typeof response.text === "string") {
			const out: AutomaticSpeechRecognitionOutput = { text: response.text };
			if (Array.isArray(response.segments)) {
				out.chunks = response.segments.map((seg) => ({
					text: seg.text,
					timestamp: [seg.start, seg.end],
				}));
			}
			return out;
		}
		throw new InferenceClientProviderOutputError(
			`Received malformed response from ${this.provider} automatic-speech-recognition API: ${JSON.stringify(response)}`,
		);
	}
}

/**
 * OpenAI-compatible embeddings (`/v1/embeddings`)
 */
export class BaseFeatureExtractionTask extends TaskProviderHelper implements FeatureExtractionTaskHelper {
	makeRoute(): string {
		return "v1/embeddings";
	}

	preparePayload(params: BodyParams): Record<string, unknown> {
		// `model` is applied last so caller parameters cannot override the mapped provider model.
		return {
			// Required by some providers (e.g. Perplexity), ignored by the others
			input_type: "query",
			...omit(params.args, ["inputs", "parameters"]),
			...(params.args.parameters as Record<string, unknown> | undefined),
			input: params.args.inputs,
			model: params.model,
		};
	}

	async getResponse(response: OpenAICompatibleEmbeddingsResponse): Promise<FeatureExtractionOutput> {
		if (
			typeof response === "object" &&
			response !== null &&
			"data" in response &&
			Array.isArray(response.data) &&
			response.data.every(
				(item): item is OpenAICompatibleEmbeddingsResponse["data"][number] =>
					typeof item === "object" && !!item && Array.isArray(item.embedding),
			)
		) {
			return response.data.map((item) => item.embedding);
		}
		throw new InferenceClientProviderOutputError(
			`Received malformed response from ${this.provider} feature-extraction (embeddings) API: ${JSON.stringify(response)}`,
		);
	}
}

/**
 * The router serves these tasks through OpenRouter, like chat: `model` is the Hub model id,
 * with `:provider` to pin a provider.
 */
function autoRouterModel(params: BodyParams, pinnedProvider: string | undefined): string {
	const model = params.mapping?.hfModelId ?? params.model;
	return pinnedProvider ? `${model}:${pinnedProvider}` : model;
}

function autoRouterBaseUrl(params: UrlParams, baseUrl: string): string {
	if (params.authMethod !== "hf-token") {
		throw new InferenceClientRoutingError("Cannot select auto-router when using non-Hugging Face API key.");
	}
	return baseUrl;
}

export class AutoRouterTextToSpeechTask extends BaseTextToSpeechTask {
	constructor(private readonly pinnedProvider?: string) {
		super("auto" as InferenceProvider, HF_ROUTER_URL);
	}

	override makeBaseUrl(params: UrlParams): string {
		return autoRouterBaseUrl(params, this.baseUrl);
	}

	override preparePayload(params: BodyParams): Record<string, unknown> {
		return { ...super.preparePayload(params), model: autoRouterModel(params, this.pinnedProvider) };
	}
}

export class AutoRouterAutomaticSpeechRecognitionTask extends BaseAutomaticSpeechRecognitionTask {
	constructor(private readonly pinnedProvider?: string) {
		super("auto" as InferenceProvider, HF_ROUTER_URL);
	}

	override makeBaseUrl(params: UrlParams): string {
		return autoRouterBaseUrl(params, this.baseUrl);
	}

	override preparePayload(params: BodyParams): Record<string, unknown> {
		return { ...super.preparePayload(params), model: autoRouterModel(params, this.pinnedProvider) };
	}
}

export class AutoRouterFeatureExtractionTask extends BaseFeatureExtractionTask {
	constructor(private readonly pinnedProvider?: string) {
		super("auto" as InferenceProvider, HF_ROUTER_URL);
	}

	override makeBaseUrl(params: UrlParams): string {
		return autoRouterBaseUrl(params, this.baseUrl);
	}

	override preparePayload(params: BodyParams): Record<string, unknown> {
		return { ...super.preparePayload(params), model: autoRouterModel(params, this.pinnedProvider) };
	}
}

export class AutoRouterZeroShotClassificationTask
	extends TaskProviderHelper
	implements ZeroShotClassificationTaskHelper
{
	// Some System One providers restrict question keys, so use indices for arbitrary labels.
	private labels: string[] = [];

	constructor(private readonly pinnedProvider?: string) {
		super("auto" as InferenceProvider, HF_ROUTER_URL);
	}

	override makeBaseUrl(params: UrlParams): string {
		return autoRouterBaseUrl(params, this.baseUrl);
	}

	makeRoute(): string {
		return "v1/systemone";
	}

	preparePayload(params: BodyParams<ZeroShotClassificationInput & BaseArgs>): Record<string, unknown> {
		const { candidate_labels: labels, hypothesis_template, multi_label, multi_class } = params.args.parameters;
		this.labels = labels;
		const multiLabel = multi_label ?? multi_class;
		const template = hypothesis_template ?? (multiLabel ? "Is this text about {}?" : "{}");
		const descriptions = labels.map((label) => template.replace("{}", () => label));
		const questions = multiLabel
			? Object.fromEntries(descriptions.map((instructions, i) => [i, { type: "noul", instructions }]))
			: {
					label: {
						type: "choice",
						instructions: "Which label best describes this text?",
						criteria: Object.fromEntries(labels.map((label, i) => [label, descriptions[i]])),
					},
				};
		return { model: autoRouterModel(params, this.pinnedProvider), state: params.args.inputs, questions };
	}

	async getResponse(response: {
		answers: Record<
			string,
			| { type: "choice"; choice: string; probabilities?: Record<string, number>; confidence?: number }
			| { type: "noul"; noul: number }
			| { type: "refusal" }
		>;
	}): Promise<ZeroShotClassificationOutput> {
		const scores: ZeroShotClassificationOutput = [];
		for (const [key, answer] of Object.entries(response?.answers ?? {})) {
			if (answer.type === "choice" && answer.probabilities) {
				for (const [label, score] of Object.entries(answer.probabilities)) {
					scores.push({ label, score });
				}
			} else if (answer.type === "choice" && typeof answer.confidence === "number") {
				scores.push({ label: answer.choice, score: answer.confidence });
			} else if (answer.type === "noul") {
				scores.push({ label: this.labels[Number(key)], score: answer.noul });
			} else {
				throw new InferenceClientProviderOutputError(`No score for System One question '${key}' (${answer.type}).`);
			}
		}
		if (!scores.length || scores.some(({ label, score }) => typeof label !== "string" || typeof score !== "number")) {
			throw new InferenceClientProviderOutputError("Expected System One classification scores.");
		}
		return scores.sort((a, b) => b.score - a.score);
	}
}
