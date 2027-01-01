/**
 * See the registered mapping of HF model ID => Replicate model ID here:
 *
 * https://huggingface.co/api/partners/replicate/models
 *
 * This is a publicly available mapping.
 *
 * If you want to try to run inference for a new model locally before it's registered on huggingface.co,
 * you can add it to the dictionary "HARDCODED_MODEL_ID_MAPPING" in consts.ts, for dev purposes.
 *
 * - If you work at Replicate and want to update this mapping, please use the model mapping API we provide on huggingface.co
 * - If you're a community member and want to add a new supported HF model to Replicate, please open an issue on the present repo
 * and we will tag Replicate team members.
 *
 * Thanks!
 */
import {
	InferenceClientInputError,
	InferenceClientProviderApiError,
	InferenceClientProviderOutputError,
} from "../errors.js";
import { isUrl } from "../lib/isUrl.js";
import type { BodyParams, HeaderParams, OutputType, RequestArgs, UrlParams } from "../types.js";
import { dataUrlFromBlob } from "../utils/dataUrlFromBlob.js";
import { delay } from "../utils/delay.js";
import { omit } from "../utils/omit.js";
import {
	TaskProviderHelper,
	type AutomaticSpeechRecognitionTaskHelper,
	type ImageToImageTaskHelper,
	type ImageToVideoTaskHelper,
	type TextToImageTaskHelper,
	type TextToVideoTaskHelper,
} from "./providerHelper.js";
import type { ImageToImageArgs } from "../tasks/cv/imageToImage.js";
import type { ImageToVideoArgs } from "../tasks/cv/imageToVideo.js";
import type { AutomaticSpeechRecognitionArgs } from "../tasks/audio/automaticSpeechRecognition.js";
import type { AutomaticSpeechRecognitionOutput } from "@huggingface/tasks";
import { base64FromBytes } from "../utils/base64FromBytes.js";

export interface ReplicateOutput {
	output?: string | string[] | Record<string, unknown>;
}

const REPLICATE_STATUSES = ["starting", "processing", "succeeded", "failed", "canceled", "aborted", "queued"] as const;

type ReplicatePredictionStatus = (typeof REPLICATE_STATUSES)[number];

interface ReplicateAsyncResponse extends ReplicateOutput {
	id?: string;
	status?: ReplicatePredictionStatus;
	error?: unknown;
	urls?: {
		get?: string;
	};
}

const POLLING_INTERVAL_MS = 500;

function headersInitToRecord(headers?: HeadersInit): Record<string, string> {
	if (!headers) {
		return {};
	}
	if (headers instanceof Headers) {
		return Object.fromEntries(headers.entries());
	}
	if (Array.isArray(headers)) {
		return Object.fromEntries(headers);
	}
	return { ...headers };
}

function getErrorMessage(error: unknown): string | undefined {
	if (!error) {
		return undefined;
	}
	if (typeof error === "string") {
		return error;
	}
	if (typeof error === "object" && "message" in error && typeof error.message === "string") {
		return error.message;
	}
	return undefined;
}

abstract class ReplicateTask extends TaskProviderHelper {
	constructor(url?: string) {
		super("replicate", url || "https://api.replicate.com");
	}

	makeRoute(params: UrlParams): string {
		if (params.model.includes(":")) {
			return "v1/predictions";
		}
		return `v1/models/${params.model}/predictions`;
	}
	preparePayload(params: BodyParams): Record<string, unknown> {
		return {
			input: {
				...omit(params.args, ["inputs", "parameters"]),
				...(params.args.parameters as Record<string, unknown>),
				prompt: params.args.inputs,
			},
			version: params.model.includes(":") ? params.model.split(":")[1] : undefined,
		};
	}
	override prepareHeaders(params: HeaderParams, binary: boolean): Record<string, string> {
		const headers: Record<string, string> = { Authorization: `Bearer ${params.accessToken}` };
		if (!binary) {
			headers["Content-Type"] = "application/json";
		}
		return headers;
	}

	override makeUrl(params: UrlParams): string {
		const baseUrl = this.makeBaseUrl(params);
		if (params.model.includes(":")) {
			return `${baseUrl}/v1/predictions`;
		}
		return `${baseUrl}/v1/models/${params.model}/predictions`;
	}

	protected async ensureFinalResponse(
		response: ReplicateOutput | Blob | ReplicateAsyncResponse,
		requestUrl?: string,
		headers?: HeadersInit,
		signal?: AbortSignal,
	): Promise<ReplicateOutput | Blob> {
		if (response instanceof Blob) {
			return response;
		}

		if (!response || typeof response !== "object") {
			return response as ReplicateOutput;
		}

		const asyncResponse = response as ReplicateAsyncResponse;
		switch (asyncResponse.status) {
			case "succeeded":
				return asyncResponse;
			case "failed":
			case "canceled":
			case "aborted": {
				const message = getErrorMessage(asyncResponse.error);
				throw new InferenceClientProviderOutputError(
					`Replicate prediction ${asyncResponse.status}${message ? `: ${message}` : ""}`,
				);
			}
			case undefined:
				if ("output" in asyncResponse && asyncResponse.output !== undefined && asyncResponse.output !== null) {
					return asyncResponse;
				}
				throw new InferenceClientProviderOutputError(
					"Received malformed response from Replicate API: missing status and output",
				);
			case "starting":
			case "processing":
			case "queued":
				break;
			default:
				throw new InferenceClientProviderOutputError(
					`Unknown Replicate prediction status: ${String(asyncResponse.status)}`,
				);
		}

		if (!requestUrl || !headers) {
			throw new InferenceClientInputError("Request URL and headers are required to poll Replicate predictions");
		}

		const pollUrl = this.getPollUrl(asyncResponse, requestUrl);
		if (!pollUrl) {
			throw new InferenceClientProviderOutputError(
				"Received incomplete response from Replicate API: missing polling URL",
			);
		}

		const pollHeaders: Record<string, string> = {};
		for (const [key, value] of Object.entries(headersInitToRecord(headers))) {
			if (key.toLowerCase() !== "content-type") {
				pollHeaders[key] = value;
			}
		}

		while (true) {
			await delay(POLLING_INTERVAL_MS, signal);
			const pollResponse = await fetch(pollUrl, {
				method: "GET",
				headers: pollHeaders,
				signal,
			});

			if (!pollResponse.ok) {
				throw new InferenceClientProviderApiError(
					"Failed to fetch prediction status from Replicate API",
					{ url: pollUrl, method: "GET" },
					{
						requestId: pollResponse.headers.get("x-request-id") ?? "",
						status: pollResponse.status,
						body: await pollResponse.text(),
					},
				);
			}

			const prediction = (await pollResponse.json()) as ReplicateAsyncResponse;
			switch (prediction.status) {
				case "succeeded":
					return prediction;
				case "failed":
				case "canceled":
				case "aborted": {
					const message = getErrorMessage(prediction.error);
					throw new InferenceClientProviderOutputError(
						`Replicate prediction ${prediction.status}${message ? `: ${message}` : ""}`,
					);
				}
				case "starting":
				case "processing":
				case "queued":
					continue;
				default:
					throw new InferenceClientProviderOutputError(
						`Unknown Replicate prediction status: ${String(prediction.status)}`,
					);
			}
		}
	}

	private getPollUrl(response: ReplicateAsyncResponse, requestUrl: string): string | undefined {
		try {
			const parsedRequestUrl = new URL(requestUrl);
			let pollPath: string | undefined;
			if (response.urls && typeof response.urls === "object" && typeof response.urls.get === "string") {
				pollPath = new URL(response.urls.get).pathname;
			} else if (typeof response.id === "string" && response.id.length > 0) {
				pollPath = `/v1/predictions/${response.id}`;
			}
			if (!pollPath) {
				return undefined;
			}
			const baseUrl = `${parsedRequestUrl.protocol}//${parsedRequestUrl.host}${
				parsedRequestUrl.host === "router.huggingface.co" ? "/replicate" : ""
			}`;
			return `${baseUrl}${pollPath}`;
		} catch {
			return undefined;
		}
	}
}

export class ReplicateTextToImageTask extends ReplicateTask implements TextToImageTaskHelper {
	override preparePayload(params: BodyParams): Record<string, unknown> {
		return {
			input: {
				...omit(params.args, ["inputs", "parameters"]),
				...(params.args.parameters as Record<string, unknown>),
				prompt: params.args.inputs,
				lora_weights:
					params.mapping?.adapter === "lora" && params.mapping.adapterWeightsPath
						? `https://huggingface.co/${params.mapping.hfModelId}`
						: undefined,
			},
			version: params.model.includes(":") ? params.model.split(":")[1] : undefined,
		};
	}

	override async getResponse(
		res: ReplicateOutput | Blob,
		url?: string,
		headers?: HeadersInit,
		outputType?: OutputType,
		signal?: AbortSignal,
	): Promise<string | Blob | Record<string, unknown>> {
		const finalResponse = await this.ensureFinalResponse(res, url, headers, signal);

		// Handle string output
		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			"output" in finalResponse &&
			typeof finalResponse.output === "string" &&
			isUrl(finalResponse.output)
		) {
			if (outputType === "json") {
				return { ...finalResponse };
			}
			if (outputType === "url") {
				return finalResponse.output;
			}
			const urlResponse = await fetch(finalResponse.output, { signal });
			const blob = await urlResponse.blob();
			return outputType === "dataUrl" ? dataUrlFromBlob(blob) : blob;
		}

		// Handle array output
		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			"output" in finalResponse &&
			Array.isArray(finalResponse.output) &&
			finalResponse.output.length > 0 &&
			typeof finalResponse.output[0] === "string"
		) {
			if (outputType === "json") {
				return { ...finalResponse };
			}
			if (outputType === "url") {
				return finalResponse.output[0];
			}
			const urlResponse = await fetch(finalResponse.output[0], { signal });
			const blob = await urlResponse.blob();
			return outputType === "dataUrl" ? dataUrlFromBlob(blob) : blob;
		}

		throw new InferenceClientProviderOutputError("Received malformed response from Replicate text-to-image API");
	}
}

export class ReplicateTextToSpeechTask extends ReplicateTask {
	override preparePayload(params: BodyParams): Record<string, unknown> {
		const payload = super.preparePayload(params);

		const input = payload["input"];
		if (typeof input === "object" && input !== null && "prompt" in input) {
			const inputObj = input as Record<string, unknown>;
			inputObj["text"] = inputObj["prompt"];
			delete inputObj["prompt"];
		}

		return payload;
	}

	override async getResponse(
		response: ReplicateOutput | Blob,
		url?: string,
		headers?: HeadersInit,
		_outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob> {
		const finalResponse = await this.ensureFinalResponse(response, url, headers, signal);
		if (finalResponse instanceof Blob) {
			return finalResponse;
		}
		if (finalResponse && typeof finalResponse === "object") {
			if ("output" in finalResponse) {
				if (typeof finalResponse.output === "string") {
					const urlResponse = await fetch(finalResponse.output, { signal });
					return await urlResponse.blob();
				} else if (Array.isArray(finalResponse.output) && typeof finalResponse.output[0] === "string") {
					const urlResponse = await fetch(finalResponse.output[0], { signal });
					return await urlResponse.blob();
				}
			}
		}
		throw new InferenceClientProviderOutputError("Received malformed response from Replicate text-to-speech API");
	}
}

export class ReplicateTextToVideoTask extends ReplicateTask implements TextToVideoTaskHelper {
	override async getResponse(
		response: ReplicateOutput,
		url?: string,
		headers?: HeadersInit,
		_outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob> {
		const finalResponse = await this.ensureFinalResponse(response, url, headers, signal);
		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			!!finalResponse &&
			"output" in finalResponse &&
			Array.isArray(finalResponse.output) &&
			finalResponse.output.length > 0 &&
			typeof finalResponse.output[0] === "string" &&
			isUrl(finalResponse.output[0])
		) {
			const urlResponse = await fetch(finalResponse.output[0], { signal });
			return await urlResponse.blob();
		}

		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			!!finalResponse &&
			"output" in finalResponse &&
			typeof finalResponse.output === "string" &&
			isUrl(finalResponse.output)
		) {
			const urlResponse = await fetch(finalResponse.output, { signal });
			return await urlResponse.blob();
		}

		throw new InferenceClientProviderOutputError("Received malformed response from Replicate text-to-video API");
	}
}

export class ReplicateImageToVideoTask extends ReplicateTask implements ImageToVideoTaskHelper {
	override preparePayload(params: BodyParams<ImageToVideoArgs>): Record<string, unknown> {
		const imageInput = params.args.inputs; // This will be processed in preparePayloadAsync
		return {
			input: {
				...omit(params.args, ["inputs", "parameters"]),
				...params.args.parameters,
				// Different Replicate video models expect the input image in different keys
				image: imageInput,
				images: [imageInput],
				input_image: imageInput,
				input_images: [imageInput],
				first_frame_image: imageInput,
				lora_weights:
					params.mapping?.adapter === "lora" && params.mapping.adapterWeightsPath
						? `https://huggingface.co/${params.mapping.hfModelId}`
						: undefined,
			},
			version: params.model.includes(":") ? params.model.split(":")[1] : undefined,
		};
	}

	async preparePayloadAsync(args: ImageToVideoArgs): Promise<RequestArgs> {
		const { inputs, ...restArgs } = args;

		const bytes = new Uint8Array(await inputs.arrayBuffer());
		const base64 = base64FromBytes(bytes);
		const imageInput = `data:${inputs.type || "image/jpeg"};base64,${base64}`;

		return {
			...restArgs,
			inputs: imageInput,
		};
	}

	override async getResponse(
		response: ReplicateOutput,
		url?: string,
		headers?: HeadersInit,
		_outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob> {
		const finalResponse = await this.ensureFinalResponse(response, url, headers, signal);
		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			!!finalResponse &&
			"output" in finalResponse &&
			Array.isArray(finalResponse.output) &&
			finalResponse.output.length > 0 &&
			typeof finalResponse.output[0] === "string" &&
			isUrl(finalResponse.output[0])
		) {
			const urlResponse = await fetch(finalResponse.output[0], { signal });
			return await urlResponse.blob();
		}

		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			!!finalResponse &&
			"output" in finalResponse &&
			typeof finalResponse.output === "string" &&
			isUrl(finalResponse.output)
		) {
			const urlResponse = await fetch(finalResponse.output, { signal });
			return await urlResponse.blob();
		}

		throw new InferenceClientProviderOutputError("Received malformed response from Replicate image-to-video API");
	}
}

export class ReplicateAutomaticSpeechRecognitionTask
	extends ReplicateTask
	implements AutomaticSpeechRecognitionTaskHelper
{
	override preparePayload(params: BodyParams): Record<string, unknown> {
		return {
			input: {
				...omit(params.args, ["inputs", "parameters"]),
				...(params.args.parameters as Record<string, unknown>),
				audio: params.args.inputs, // This will be processed in preparePayloadAsync
			},
			version: params.model.includes(":") ? params.model.split(":")[1] : undefined,
		};
	}

	async preparePayloadAsync(args: AutomaticSpeechRecognitionArgs): Promise<RequestArgs> {
		const blob = "data" in args && args.data instanceof Blob ? args.data : "inputs" in args ? args.inputs : undefined;

		if (!blob || !(blob instanceof Blob)) {
			throw new Error("Audio input must be a Blob");
		}

		// Convert Blob to base64 data URL
		const bytes = new Uint8Array(await blob.arrayBuffer());
		const base64 = base64FromBytes(bytes);
		const audioInput = `data:${blob.type || "audio/wav"};base64,${base64}`;

		return {
			...("data" in args ? omit(args, "data") : omit(args, "inputs")),
			inputs: audioInput,
		};
	}

	override async getResponse(
		response: ReplicateOutput,
		url?: string,
		headers?: HeadersInit,
		_outputType?: undefined,
		signal?: AbortSignal,
	): Promise<AutomaticSpeechRecognitionOutput> {
		const finalResponse = (await this.ensureFinalResponse(response, url, headers, signal)) as ReplicateOutput;
		if (typeof finalResponse?.output === "string") {
			return { text: finalResponse.output };
		}
		if (Array.isArray(finalResponse?.output) && typeof finalResponse.output[0] === "string") {
			return { text: finalResponse.output[0] };
		}

		const out = finalResponse?.output as
			| undefined
			| {
					transcription?: string;
					translation?: string;
					txt_file?: string;
			  };
		if (out && typeof out === "object") {
			if (typeof out.transcription === "string") {
				return { text: out.transcription };
			}
			if (typeof out.translation === "string") {
				return { text: out.translation };
			}
			if (typeof out.txt_file === "string") {
				const r = await fetch(out.txt_file, { signal });
				return { text: await r.text() };
			}
		}
		throw new InferenceClientProviderOutputError(
			"Received malformed response from Replicate automatic-speech-recognition API",
		);
	}
}

export class ReplicateImageToImageTask extends ReplicateTask implements ImageToImageTaskHelper {
	override preparePayload(params: BodyParams<ImageToImageArgs>): Record<string, unknown> {
		const imageInput = params.args.inputs; // This will be processed in preparePayloadAsync
		return {
			input: {
				...omit(params.args, ["inputs", "parameters"]),
				...params.args.parameters,
				// Different Replicate models expect the image in different keys
				image: imageInput,
				images: [imageInput],
				input_image: imageInput,
				input_images: [imageInput],
				lora_weights:
					params.mapping?.adapter === "lora" && params.mapping.adapterWeightsPath
						? `https://huggingface.co/${params.mapping.hfModelId}`
						: undefined,
			},
			version: params.model.includes(":") ? params.model.split(":")[1] : undefined,
		};
	}

	async preparePayloadAsync(args: ImageToImageArgs): Promise<RequestArgs> {
		const { inputs, ...restArgs } = args;

		// Convert Blob to base64 data URL
		const bytes = new Uint8Array(await inputs.arrayBuffer());
		const base64 = base64FromBytes(bytes);
		const imageInput = `data:${inputs.type || "image/jpeg"};base64,${base64}`;

		return {
			...restArgs,
			inputs: imageInput,
		};
	}

	override async getResponse(
		response: ReplicateOutput,
		url?: string,
		headers?: HeadersInit,
		_outputType?: undefined,
		signal?: AbortSignal,
	): Promise<Blob> {
		const finalResponse = await this.ensureFinalResponse(response, url, headers, signal);
		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			!!finalResponse &&
			"output" in finalResponse &&
			Array.isArray(finalResponse.output) &&
			finalResponse.output.length > 0 &&
			typeof finalResponse.output[0] === "string"
		) {
			const urlResponse = await fetch(finalResponse.output[0], { signal });
			return await urlResponse.blob();
		}

		if (
			typeof finalResponse === "object" &&
			!(finalResponse instanceof Blob) &&
			!!finalResponse &&
			"output" in finalResponse &&
			typeof finalResponse.output === "string" &&
			isUrl(finalResponse.output)
		) {
			const urlResponse = await fetch(finalResponse.output, { signal });
			return await urlResponse.blob();
		}

		throw new InferenceClientProviderOutputError("Received malformed response from Replicate image-to-image API");
	}
}
