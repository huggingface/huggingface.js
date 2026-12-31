import { parseGGUFQuantLabel } from "./gguf.js";
import type { ModelData } from "./model-data.js";
import type { PipelineType } from "./pipelines.js";
import { shellQuoteArg, stringifyMessages } from "./snippets/common.js";
import { getModelInputSnippet } from "./snippets/inputs.js";
import type { ChatCompletionInputMessage } from "./tasks/index.js";

export interface LocalAppSnippet {
	/**
	 * Title of the snippet
	 */
	title: string;
	/**
	 * Optional setup guide
	 */
	setup?: string;
	/**
	 * Content (or command) to be run
	 */
	content: string | string[];
}

/**
 * Elements configurable by a local app.
 */
export type LocalApp = {
	/**
	 * Name that appears in buttons
	 */
	prettyLabel: string;
	/**
	 * Link to get more info about a local app (website etc)
	 */
	docsUrl: string;
	/**
	 * Additional links to display (max 2)
	 */
	links?: { label: string; url: string }[] | ((model: ModelData) => { label: string; url: string }[]);
	/**
	 * main category of app
	 */
	mainTask: PipelineType;
	/**
	 * Whether to display a pill "macOS-only"
	 */
	macOSOnly?: boolean;

	comingSoon?: boolean;
	/**
	 * IMPORTANT: function to figure out whether to display the button on a model page's main "Use this model" dropdown.
	 */
	displayOnModelPage: (model: ModelData) => boolean;
} & (
	| {
			/**
			 * If the app supports deeplink, URL to open.
			 */
			deeplink: (model: ModelData, filepath?: string) => URL;
	  }
	| {
			/**
			 * And if not (mostly llama.cpp), snippet to copy/paste in your terminal
			 * Support the placeholder {{GGUF_FILE}} that will be replaced by the gguf file path or the list of available files.
			 * Support the placeholder {{QUANT_TAG}} that will be replaced by the list of available quant tags or will be removed if there are no multiple quant files in a same repo.
			 */
			snippet: (model: ModelData, filepath?: string) => string | string[] | LocalAppSnippet | LocalAppSnippet[];
	  }
);

function isAwqModel(model: ModelData): boolean {
	return model.config?.quantization_config?.quant_method === "awq";
}

function isGptqModel(model: ModelData): boolean {
	return model.config?.quantization_config?.quant_method === "gptq";
}

function isAqlmModel(model: ModelData): boolean {
	return model.config?.quantization_config?.quant_method === "aqlm";
}

function isMarlinModel(model: ModelData): boolean {
	return model.config?.quantization_config?.quant_method === "marlin";
}

function isTransformersModel(model: ModelData): boolean {
	return model.tags.includes("transformers");
}

function isTgiModel(model: ModelData): boolean {
	return model.tags.includes("text-generation-inference");
}

function isLlamaCppGgufModel(model: ModelData) {
	return !!model.gguf?.context_length;
}

function isVllmModel(model: ModelData): boolean {
	return (
		(isAwqModel(model) ||
			isGptqModel(model) ||
			isAqlmModel(model) ||
			isMarlinModel(model) ||
			isLlamaCppGgufModel(model) ||
			isTransformersModel(model)) &&
		(model.pipeline_tag === "text-generation" || model.pipeline_tag === "image-text-to-text")
	);
}

function isDockerModelRunnerModel(model: ModelData): boolean {
	return isLlamaCppGgufModel(model) || isVllmModel(model);
}

function isAmdRyzenModel(model: ModelData) {
	return model.tags.includes("ryzenai-hybrid") || model.tags.includes("ryzenai-npu");
}

function isMlxModel(model: ModelData) {
	return model.tags.includes("mlx");
}

/**
 * Returns the model's chat template string, coalescing across sources:
 * GGUF metadata > chat_template_jinja file > tokenizer_config.json
 */
function getChatTemplate(model: ModelData): string | undefined {
	const ct =
		model.gguf?.chat_template ?? model.config?.chat_template_jinja ?? model.config?.tokenizer_config?.chat_template;
	if (typeof ct === "string") {
		return ct;
	}
	if (Array.isArray(ct)) {
		return ct[0]?.template;
	}
	return undefined;
}

function isUnslothModel(model: ModelData) {
	return model.tags.includes("unsloth") || isLlamaCppGgufModel(model);
}

function isEmbeddingModel(model: ModelData): boolean {
	return (
		!model.tags.includes("decision-model") &&
		(model.tags.includes("feature-extraction") ||
			model.pipeline_tag === "feature-extraction" ||
			model.pipeline_tag === "sentence-similarity")
	);
}

function isToolCallingLocalAgentModel(model: ModelData): boolean {
	return (
		(isLlamaCppGgufModel(model) || isMlxModel(model)) &&
		model.tags.includes("conversational") &&
		!!getChatTemplate(model)?.includes("tools")
	);
}

function getQuantTag(filepath?: string): string {
	const defaultTag = ":{{QUANT_TAG}}";

	if (!filepath) {
		return defaultTag;
	}

	const quantLabel = parseGGUFQuantLabel(filepath);
	return quantLabel ? `:${quantLabel}` : defaultTag;
}

const snippetLlamacpp = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const isEmbedding = isEmbeddingModel(model);
	const serverCommand = (binary: string) => {
		const snippet = isEmbedding
			? [
					"# Start a local OpenAI-compatible embeddings server:",
					`${binary} -hf ${model.id}${getQuantTag(filepath)} --embeddings`,
				]
			: [
					"# Start a local OpenAI-compatible server with a web UI:",
					`${binary} -hf ${model.id}${getQuantTag(filepath)}`,
				];
		return snippet.join("\n");
	};
	const cliCommand = (binary: string) => {
		const snippet = ["# Run inference directly in the terminal:", `${binary} -hf ${model.id}${getQuantTag(filepath)}`];
		return snippet.join("\n");
	};
	// Embedding models don't generate text, so there is no CLI command for them
	const commands = (serverBinary: string, cliBinary: string) =>
		isEmbedding ? [serverCommand(serverBinary)] : [serverCommand(serverBinary), cliCommand(cliBinary)];
	return [
		{
			title: "Install (macOS, Linux)",
			setup: "curl -LsSf https://llama.app/install.sh | sh",
			content: commands("llama serve", "llama cli"),
		},
		{
			title: "Install from WinGet (Windows)",
			setup: "winget install llama.cpp",
			content: commands("llama serve", "llama cli"),
		},
		{
			title: "Build from source code",
			setup: [
				"git clone https://github.com/ggml-org/llama.cpp.git",
				"cd llama.cpp",
				"cmake -B build",
				"cmake --build build -j --target llama-app",
			].join("\n"),
			content: commands("./build/bin/llama serve", "./build/bin/llama cli"),
		},
		// `docker model run` starts a chat session, which embedding models don't support
		...(isEmbedding
			? []
			: [
					{
						title: "Use Docker",
						content: snippetDockerModelRunner(model, filepath),
					},
				]),
	];
};

const snippetNodeLlamaCppCli = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const tagName = getQuantTag(filepath);
	return [
		{
			title: "Chat with the model",
			content: `npx -y node-llama-cpp chat hf:${model.id}${tagName}`,
		},
		{
			title: "Estimate the model compatibility with your hardware",
			content: `npx -y node-llama-cpp inspect estimate hf:${model.id}${tagName}`,
		},
	];
};

const snippetOllama = (model: ModelData, filepath?: string): string => {
	// The Hub also accepts full filenames as Ollama tags. Unlike a quantization
	// label, this identifies the selected file even with nonstandard filenames.
	const tag = filepath && !filepath.includes("/") ? `:${shellQuoteArg(filepath)}` : getQuantTag(filepath);
	return `ollama run hf.co/${model.id}${tag}`;
};

const snippetLocalAI = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const command = (binary: string) =>
		[
			"# Load and run the model:",
			`${binary} huggingface://${model.id}/${filepath ? shellQuoteArg(filepath) : "{{GGUF_FILE}}"}`,
		].join("\n");
	return [
		{
			title: "Install from binary",
			setup: "curl https://localai.io/install.sh | sh",
			content: command("local-ai run"),
		},
		{
			title: "Use Docker images",
			setup: [
				// prettier-ignore
				"# Pull the image:",
				"docker pull localai/localai:latest-cpu",
			].join("\n"),
			content: command(
				"docker run -p 8080:8080 --name localai -v $PWD/models:/build/models localai/localai:latest-cpu",
			),
		},
	];
};

const snippetVllm = (model: ModelData): LocalAppSnippet[] => {
	const messages = getModelInputSnippet(model) as ChatCompletionInputMessage[];

	const isMistral = model.tags.includes("mistral-common");
	const mistralFlags = isMistral
		? " --tokenizer_mode mistral --config_format mistral --load_format mistral --tool-call-parser mistral --enable-auto-tool-choice"
		: "";

	const setup = isMistral
		? [
				"# Install vLLM from pip:",
				"pip install vllm",
				"# Install mistral-common:",
				"pip install --upgrade mistral-common",
			].join("\n")
		: ["# Install vLLM from pip:", "pip install vllm"].join("\n");

	const serverCommand = `# Start the vLLM server:
vllm serve "${model.id}"${mistralFlags}`;

	const runCommandInstruct = `# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/chat/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "${model.id}",
		"messages": ${stringifyMessages(messages, {
			indent: "\t\t",
			attributeKeyQuotes: true,
			customContentEscaper: (str) => str.replace(/'/g, "'\\''"),
		})}
	}'`;
	const runCommandNonInstruct = `# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "${model.id}",
		"prompt": "Once upon a time,",
		"max_tokens": 512,
		"temperature": 0.5
	}'`;
	const runCommand = model.tags.includes("conversational") ? runCommandInstruct : runCommandNonInstruct;

	return [
		{
			title: "Install from pip and serve model",
			setup: setup,
			content: [serverCommand, runCommand],
		},
		{
			title: "Use Docker",
			content: snippetDockerModelRunner(model),
		},
	];
};
const snippetSglang = (model: ModelData): LocalAppSnippet[] => {
	const messages = getModelInputSnippet(model) as ChatCompletionInputMessage[];

	const setup = ["# Install SGLang from pip:", "pip install sglang"].join("\n");
	const serverCommand = `# Start the SGLang server:
python3 -m sglang.launch_server \\
    --model-path "${model.id}" \\
    --host 0.0.0.0 \\
    --port 30000`;
	const dockerCommand = `docker run --gpus all \\
    --shm-size 32g \\
    -p 30000:30000 \\
    -v ~/.cache/huggingface:/root/.cache/huggingface \\
    --env "HF_TOKEN=<secret>" \\
    --ipc=host \\
    lmsysorg/sglang:latest \\
    python3 -m sglang.launch_server \\
        --model-path "${model.id}" \\
        --host 0.0.0.0 \\
        --port 30000`;
	const runCommandInstruct = `# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:30000/v1/chat/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "${model.id}",
		"messages": ${stringifyMessages(messages, {
			indent: "\t\t",
			attributeKeyQuotes: true,
			customContentEscaper: (str) => str.replace(/'/g, "'\\''"),
		})}
	}'`;
	const runCommandNonInstruct = `# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:30000/v1/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "${model.id}",
		"prompt": "Once upon a time,",
		"max_tokens": 512,
		"temperature": 0.5
	}'`;
	const runCommand = model.tags.includes("conversational") ? runCommandInstruct : runCommandNonInstruct;

	return [
		{
			title: "Install from pip and serve model",
			setup: setup,
			content: [serverCommand, runCommand],
		},
		{
			title: "Use Docker images",
			setup: dockerCommand,
			content: [runCommand],
		},
	];
};
const snippetTgi = (model: ModelData): LocalAppSnippet[] => {
	const runCommand = [
		"# Call the server using curl:",
		`curl -X POST "http://localhost:8000/v1/chat/completions" \\`,
		`	-H "Content-Type: application/json" \\`,
		`	--data '{`,
		`		"model": "${model.id}",`,
		`		"messages": [`,
		`			{"role": "user", "content": "What is the capital of France?"}`,
		`		]`,
		`	}'`,
	];
	return [
		{
			title: "Use Docker images",
			setup: [
				"# Deploy with docker on Linux:",
				`docker run --gpus all \\`,
				`	-v ~/.cache/huggingface:/root/.cache/huggingface \\`,
				` 	-e HF_TOKEN="<secret>" \\`,
				`	-p 8000:80 \\`,
				`	ghcr.io/huggingface/text-generation-inference:latest \\`,
				`	--model-id ${model.id}`,
			].join("\n"),
			content: [runCommand.join("\n")],
		},
	];
};

const snippetMlxLm = (model: ModelData): LocalAppSnippet[] => {
	const openaiCurl = [
		"# Calling the OpenAI-compatible server with curl",
		`curl -X POST "http://localhost:8080/v1/chat/completions" \\`,
		`   -H "Content-Type: application/json" \\`,
		`   --data '{`,
		`     "model": "${model.id}",`,
		`     "messages": [`,
		`       {"role": "user", "content": "Hello"}`,
		`     ]`,
		`   }'`,
	];

	return [
		{
			title: "Generate or start a chat session",
			setup: ["# Install MLX LM", "uv tool install mlx-lm"].join("\n"),
			content: [
				...(model.tags.includes("conversational")
					? ["# Interactive chat REPL", `mlx_lm.chat --model "${model.id}"`]
					: ["# Generate some text", `mlx_lm.generate --model "${model.id}" --prompt "Once upon a time"`]),
			].join("\n"),
		},
		...(model.tags.includes("conversational")
			? [
					{
						title: "Run an OpenAI-compatible server",
						setup: ["# Install MLX LM", "uv tool install mlx-lm"].join("\n"),
						content: ["# Start the server", `mlx_lm.server --model "${model.id}"`, ...openaiCurl].join("\n"),
					},
				]
			: []),
	];
};

const getLocalServerPort = (model: ModelData): number => (isMlxModel(model) ? 8080 : 9931);

const getLocalServerStep = (model: ModelData, filepath?: string): LocalAppSnippet => {
	return isMlxModel(model)
		? {
				title: "Start the MLX server",
				setup: "# Install MLX LM:\nuv tool install mlx-lm",
				content: `# Start a local OpenAI-compatible server:\nmlx_lm.server --model "${model.id}"`,
			}
		: {
				title: "Start the llama.cpp server",
				setup: "# Install llama.cpp:\nbrew install llama.cpp",
				content: `# Start a local OpenAI-compatible server:\nllama serve -hf ${model.id}${getQuantTag(filepath)}`,
			};
};

const snippetPi = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const isMLX = isMlxModel(model);
	const modelId = isMLX ? model.id : `${model.id}${getQuantTag(filepath)}`;
	const serverStep = getLocalServerStep(model, filepath);

	const modelsJson = JSON.stringify(
		{
			providers: {
				[isMLX ? "mlx-lm" : "llama-cpp"]: {
					baseUrl: `http://localhost:${getLocalServerPort(model)}/v1`,
					api: "openai-completions",
					apiKey: "none",
					models: [{ id: modelId }],
				},
			},
		},
		null,
		2,
	);

	return [
		serverStep,
		{
			title: "Configure the model in Pi",
			setup: "# Install Pi:\nnpm install -g @earendil-works/pi-coding-agent",
			content: `# Add to ~/.pi/agent/models.json:\n${modelsJson}`,
		},
		{
			title: "Run Pi",
			content: "# Start Pi in your project directory:\npi",
		},
	];
};

const snippetHermesAgent = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const modelId = isMlxModel(model) ? model.id : `${model.id}${getQuantTag(filepath)}`;
	const serverStep = getLocalServerStep(model, filepath);

	return [
		serverStep,
		{
			title: "Configure Hermes",
			setup: [
				"# Install Hermes:",
				"curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
				"hermes setup",
			].join("\n"),
			content: [
				"# Point Hermes at the local server:",
				"hermes config set model.provider custom",
				`hermes config set model.base_url http://127.0.0.1:${getLocalServerPort(model)}/v1`,
				`hermes config set model.default ${modelId}`,
			].join("\n"),
		},
		{
			title: "Run Hermes",
			content: "hermes",
		},
	];
};

const snippetOpenClaw = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const isMLX = isMlxModel(model);
	const providerId = isMLX ? "mlx-lm" : "llama-cpp";
	const modelId = isMLX ? model.id : `${model.id}${getQuantTag(filepath)}`;
	const serverStep = getLocalServerStep(model, filepath);

	return [
		serverStep,
		{
			title: "Configure OpenClaw",
			setup: "# Install OpenClaw:\nnpm install -g openclaw@latest",
			content: [
				"# Register the local server and set it as the default model:",
				"openclaw onboard --non-interactive --mode local \\",
				"  --auth-choice custom-api-key \\",
				`  --custom-base-url http://127.0.0.1:${getLocalServerPort(model)}/v1 \\`,
				`  --custom-model-id "${modelId}" \\`,
				`  --custom-provider-id ${providerId} \\`,
				"  --custom-compatibility openai \\",
				"  --custom-text-input \\",
				"  --accept-risk \\",
				"  --skip-health",
			].join("\n"),
		},
		{
			title: "Run OpenClaw",
			content: `openclaw agent --local --agent main --message "Hello from Hugging Face"`,
		},
	];
};

const snippetDockerModelRunner = (model: ModelData, filepath?: string): string => {
	// Only add quant tag for GGUF models, not safetensors
	const quantTag = isLlamaCppGgufModel(model) ? getQuantTag(filepath) : "";
	return `docker model run hf.co/${model.id}${quantTag}`;
};

const snippetLemonade = (model: ModelData, filepath?: string): LocalAppSnippet[] => {
	const modelName = model.id.includes("/") ? model.id.split("/")[1] : model.id;
	const isRyzenAI = model.tags.some((tag) => ["ryzenai-npu", "ryzenai-hybrid"].includes(tag));

	// Lemonade auto-registers pulled models as `user.<suggested_name>[-<variant>]`.
	// For GGUF/llamacpp: suggested_name is the repo name and variant is the quant tag.
	// For RyzenAI ONNX: there is no per-variant suffix.
	let pullArg: string;
	let runName: string;
	let requirements: string;
	if (isRyzenAI) {
		pullArg = model.id;
		runName = `user.${modelName}`;
		requirements = " (requires XDNA 2 NPU)";
	} else {
		const tagName = getQuantTag(filepath);
		pullArg = `${model.id}${tagName}`;
		runName = `user.${modelName}${tagName.replace(":", "-")}`;
		requirements = "";
	}

	return [
		{
			title: "Pull the model",
			setup: "# Download Lemonade from https://lemonade-server.ai/",
			content: `lemonade pull ${pullArg}`,
		},
		{
			title: `Run and chat with the model${requirements}`,
			content: `lemonade run ${runName}`,
		},
		{
			title: "List all available models",
			content: "lemonade list",
		},
	];
};

/**
 * Maps a Hub pipeline tag to the corresponding OpenVINO Model Server `--task` value.
 */
const OVMS_TASKS: Partial<Record<PipelineType, string>> = {
	"text-generation": "text_generation",
	"image-text-to-text": "text_generation",
	"feature-extraction": "embeddings",
	"sentence-similarity": "embeddings",
	"text-ranking": "rerank",
	"text-to-image": "image_generation",
	"text-to-speech": "text2speech",
	"automatic-speech-recognition": "speech2text",
};

function getOvmsTask(model: ModelData): string | undefined {
	return model.pipeline_tag ? OVMS_TASKS[model.pipeline_tag] : undefined;
}

function isOvmsModel(model: ModelData): boolean {
	return model.tags.includes("openvino") && !!getOvmsTask(model);
}

const OVMS_INSTALL_DOCS = "https://docs.openvino.ai/2026/model-server/ovms_docs_deploying_server_baremetal.html";

/**
 * Returns the hostnames of remote media (e.g. images) referenced in chat messages.
 * OVMS rejects remote media URLs unless their domain is passed via `--allowed_media_domains`.
 */
function getRemoteMediaDomains(messages: ChatCompletionInputMessage[]): string[] {
	const domains = new Set<string>();
	for (const message of messages) {
		if (!Array.isArray(message.content)) {
			continue;
		}
		for (const chunk of message.content) {
			if (chunk.type === "image_url" && chunk.image_url?.url) {
				try {
					domains.add(new URL(chunk.image_url.url).hostname);
				} catch {
					// ignore non-URL inputs (e.g. base64 data)
				}
			}
		}
	}
	return [...domains];
}

const snippetOvms = (model: ModelData): LocalAppSnippet[] => {
	const task = getOvmsTask(model) ?? "text_generation";
	const isVlm = model.pipeline_tag === "image-text-to-text";
	// Vision-language models are only served through the chat completions endpoint.
	const useChat = task === "text_generation" && (isVlm || model.tags.includes("conversational"));
	const messages = useChat ? (getModelInputSnippet(model) as ChatCompletionInputMessage[]) : [];
	const mediaDomains = getRemoteMediaDomains(messages);

	const getArgs = (modelDir: string) => [
		`--model_repository_path ${modelDir}`,
		`--source_model "${model.id}"`,
		`--task ${task}`,
		`--rest_port 8000`,
		...(mediaDomains.length ? [`--allowed_media_domains ${mediaDomains.join(",")}`] : []),
	];
	// Bash commands are split over several lines; Windows commands stay on one line to work in cmd and PowerShell.
	const bashArgs = (modelDir: string) => getArgs(modelDir).join(" \\\n\t");
	const windowsArgs = getArgs("models").join(" ");

	let callCommand: string;
	if (useChat) {
		callCommand = `# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/chat/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "${model.id}",
		"messages": ${stringifyMessages(messages, {
			indent: "\t\t",
			attributeKeyQuotes: true,
			customContentEscaper: (str) => str.replace(/'/g, "'\\''"),
		})}
	}'`;
	} else if (task === "text_generation") {
		callCommand = `# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "${model.id}",
		"prompt": "Once upon a time,",
		"max_tokens": 512
	}'`;
	} else {
		callCommand = `# Check that the model is ready:
curl http://localhost:8000/v1/models`;
	}

	return [
		{
			title: "Serve the model with the OVMS binary (Linux)",
			setup: `# Download and extract OpenVINO Model Server to ./ovms: ${OVMS_INSTALL_DOCS}`,
			content: [
				`# Start the server:
mkdir -p models
./ovms/bin/ovms ${bashArgs("models")}`,
				callCommand,
			],
		},
		{
			title: "Serve the model with the OVMS binary (Windows)",
			setup: `# Download and extract OpenVINO Model Server to .\\ovms: ${OVMS_INSTALL_DOCS}`,
			content: [
				`# Start the server:
mkdir models
.\\ovms\\ovms.exe ${windowsArgs}`,
				`# Check that the model is ready:
curl.exe http://localhost:8000/v1/models`,
			],
		},
		{
			title: "Serve the model with Docker",
			setup: "# For Intel GPU, use the openvino/model_server:latest-gpu image and add --device /dev/dri",
			content: [
				`mkdir -p models
docker run --rm --user $(id -u):$(id -g) -p 8000:8000 -v "$(pwd)/models:/models:rw" \\
	openvino/model_server:latest \\
	${bashArgs("/models")}`,
				callCommand,
			],
		},
	];
};

/**
 * Add your new local app here.
 *
 * This is open to new suggestions and awesome upcoming apps.
 *
 * /!\ IMPORTANT
 *
 * If possible, you need to support deeplinks and be as cross-platform as possible.
 *
 * Ping the HF team if we can help with anything!
 */
export const LOCAL_APPS = {
	"llama.cpp": {
		prettyLabel: "llama.cpp",
		docsUrl: "https://github.com/ggml-org/llama.cpp",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		snippet: snippetLlamacpp,
	},
	"llama-app": {
		prettyLabel: "Llama",
		docsUrl: "https://llama.app/",
		mainTask: "text-generation",
		macOSOnly: true,
		displayOnModelPage: isLlamaCppGgufModel,
		deeplink: (model, filepath?: string) => {
			const quantLabel = filepath ? parseGGUFQuantLabel(filepath) : undefined;
			return new URL(`llama://install?repo=${model.id}${quantLabel ? `&quant=${quantLabel}` : ""}`);
		},
	},
	"node-llama-cpp": {
		prettyLabel: "node-llama-cpp",
		docsUrl: "https://node-llama-cpp.withcat.ai",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		snippet: snippetNodeLlamaCppCli,
	},
	vllm: {
		prettyLabel: "vLLM",
		docsUrl: "https://docs.vllm.ai",
		mainTask: "text-generation",
		displayOnModelPage: isVllmModel,
		snippet: snippetVllm,
	},
	sglang: {
		prettyLabel: "SGLang",
		docsUrl: "https://docs.sglang.io",
		mainTask: "text-generation",
		displayOnModelPage: (model: ModelData) =>
			(isAwqModel(model) ||
				isGptqModel(model) ||
				isAqlmModel(model) ||
				isMarlinModel(model) ||
				isTransformersModel(model)) &&
			(model.pipeline_tag === "text-generation" || model.pipeline_tag === "image-text-to-text"),
		snippet: snippetSglang,
	},
	"mlx-lm": {
		prettyLabel: "MLX LM",
		docsUrl: "https://github.com/ml-explore/mlx-lm",
		mainTask: "text-generation",
		displayOnModelPage: (model) => model.pipeline_tag === "text-generation" && isMlxModel(model),
		snippet: snippetMlxLm,
	},
	tgi: {
		prettyLabel: "TGI",
		docsUrl: "https://huggingface.co/docs/text-generation-inference/",
		mainTask: "text-generation",
		displayOnModelPage: isTgiModel,
		snippet: snippetTgi,
	},
	lmstudio: {
		prettyLabel: "LM Studio",
		docsUrl: "https://lmstudio.ai",
		mainTask: "text-generation",
		displayOnModelPage: (model) => isLlamaCppGgufModel(model) || isMlxModel(model),
		deeplink: (model, filepath) =>
			new URL(`lmstudio://open_from_hf?model=${model.id}${filepath ? `&file=${encodeURIComponent(filepath)}` : ""}`),
	},
	localai: {
		prettyLabel: "LocalAI",
		docsUrl: "https://github.com/mudler/LocalAI",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		snippet: snippetLocalAI,
	},
	jan: {
		prettyLabel: "Jan",
		docsUrl: "https://jan.ai",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		deeplink: (model) => new URL(`jan://models/huggingface/${model.id}`),
	},
	"atomic-chat": {
		prettyLabel: "Atomic Chat",
		docsUrl: "https://atomic.chat",
		mainTask: "text-generation",
		displayOnModelPage: (model) => isLlamaCppGgufModel(model) || isMlxModel(model),
		deeplink: (model) => new URL(`atomic-chat://models/huggingface/${model.id}`),
	},
	backyard: {
		prettyLabel: "Backyard AI",
		docsUrl: "https://backyard.ai",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		deeplink: (model) => new URL(`https://backyard.ai/hf/model/${model.id}`),
	},
	jellybox: {
		prettyLabel: "Jellybox",
		docsUrl: "https://jellybox.com",
		mainTask: "text-generation",
		displayOnModelPage: (model) =>
			isLlamaCppGgufModel(model) ||
			(model.library_name === "diffusers" &&
				model.tags.includes("safetensors") &&
				(model.pipeline_tag === "text-to-image" || model.tags.includes("lora"))),
		deeplink: (model) => {
			if (isLlamaCppGgufModel(model)) {
				return new URL(`jellybox://llm/models/huggingface/LLM/${model.id}`);
			} else if (model.tags.includes("lora")) {
				return new URL(`jellybox://image/models/huggingface/ImageLora/${model.id}`);
			} else {
				return new URL(`jellybox://image/models/huggingface/Image/${model.id}`);
			}
		},
	},
	msty: {
		prettyLabel: "Msty",
		docsUrl: "https://msty.app",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		deeplink: (model) => new URL(`msty://models/search/hf/${model.id}`),
	},
	recursechat: {
		prettyLabel: "RecurseChat",
		docsUrl: "https://recurse.chat",
		mainTask: "text-generation",
		macOSOnly: true,
		displayOnModelPage: isLlamaCppGgufModel,
		deeplink: (model) => new URL(`recursechat://new-hf-gguf-model?hf-model-id=${model.id}`),
	},
	drawthings: {
		prettyLabel: "Draw Things",
		docsUrl: "https://drawthings.ai",
		mainTask: "text-to-image",
		macOSOnly: true,
		displayOnModelPage: (model) =>
			model.library_name === "diffusers" && (model.pipeline_tag === "text-to-image" || model.tags.includes("lora")),
		deeplink: (model) => {
			if (model.tags.includes("lora")) {
				return new URL(`https://drawthings.ai/import/diffusers/pipeline.load_lora_weights?repo_id=${model.id}`);
			} else {
				return new URL(`https://drawthings.ai/import/diffusers/pipeline.from_pretrained?repo_id=${model.id}`);
			}
		},
	},
	diffusionbee: {
		prettyLabel: "DiffusionBee",
		docsUrl: "https://diffusionbee.com",
		mainTask: "text-to-image",
		macOSOnly: true,
		displayOnModelPage: (model) => model.library_name === "diffusers" && model.pipeline_tag === "text-to-image",
		deeplink: (model) => new URL(`https://diffusionbee.com/huggingface_import?model_id=${model.id}`),
	},
	joyfusion: {
		prettyLabel: "JoyFusion",
		docsUrl: "https://joyfusion.app",
		mainTask: "text-to-image",
		macOSOnly: true,
		displayOnModelPage: (model) =>
			model.tags.includes("coreml") && model.tags.includes("joyfusion") && model.pipeline_tag === "text-to-image",
		deeplink: (model) => new URL(`https://joyfusion.app/import_from_hf?repo_id=${model.id}`),
	},
	ollama: {
		prettyLabel: "Ollama",
		docsUrl: "https://ollama.com",
		mainTask: "text-generation",
		displayOnModelPage: isLlamaCppGgufModel,
		snippet: snippetOllama,
	},
	unsloth: {
		prettyLabel: "Unsloth Desktop",
		docsUrl: "https://unsloth.ai/docs",
		mainTask: "text-generation",
		displayOnModelPage: isUnslothModel,
		deeplink: (model, filepath) => {
			const url = new URL("unsloth://open_from_hf");
			url.searchParams.set("model", model.id);
			if (filepath) {
				url.searchParams.set("file", filepath);
			}
			return url;
		},
	},
	"docker-model-runner": {
		prettyLabel: "Docker Model Runner",
		docsUrl: "https://docs.docker.com/ai/model-runner/",
		mainTask: "text-generation",
		displayOnModelPage: isDockerModelRunnerModel,
		snippet: snippetDockerModelRunner,
	},
	lemonade: {
		prettyLabel: "Lemonade",
		docsUrl: "https://lemonade-server.ai",
		mainTask: "text-generation",
		displayOnModelPage: (model) => isLlamaCppGgufModel(model) || isAmdRyzenModel(model),
		snippet: snippetLemonade,
	},
	ovms: {
		prettyLabel: "OpenVINO Model Server",
		docsUrl: "https://docs.openvino.ai/nightly/model-server/ovms_what_is_openvino_model_server.html",
		mainTask: "text-generation",
		displayOnModelPage: isOvmsModel,
		snippet: snippetOvms,
	},
	pi: {
		prettyLabel: "Pi",
		docsUrl: "https://github.com/earendil-works/pi",
		mainTask: "text-generation",
		displayOnModelPage: isToolCallingLocalAgentModel,
		snippet: snippetPi,
	},
	"hermes-agent": {
		prettyLabel: "Hermes Agent",
		docsUrl: "https://hermes-agent.nousresearch.com/",
		mainTask: "text-generation",
		displayOnModelPage: isToolCallingLocalAgentModel,
		snippet: snippetHermesAgent,
	},
	openclaw: {
		prettyLabel: "OpenClaw",
		docsUrl: "https://github.com/openclaw/openclaw",
		mainTask: "text-generation",
		displayOnModelPage: isToolCallingLocalAgentModel,
		snippet: snippetOpenClaw,
	},
} satisfies Record<string, LocalApp>;

export type LocalAppKey = keyof typeof LOCAL_APPS;
