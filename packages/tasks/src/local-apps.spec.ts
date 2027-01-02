import { describe, expect, it } from "vitest";
import { LOCAL_APPS } from "./local-apps.js";
import type { ModelData } from "./model-data.js";

describe("local-apps", () => {
	it("llama.cpp conversational", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["llama.cpp"];
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content).toEqual([
			`# Start a local OpenAI-compatible server with a web UI:
llama serve -hf bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}`,
			`# Run inference directly in the terminal:
llama cli -hf bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}`,
		]);
	});

	it("llama.cpp non-conversational", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["llama.cpp"];
		const model: ModelData = {
			id: "mlabonne/gemma-2b-GGUF",
			tags: [],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content).toEqual([
			`# Start a local OpenAI-compatible server with a web UI:
llama serve -hf mlabonne/gemma-2b-GGUF:{{QUANT_TAG}}`,
			`# Run inference directly in the terminal:
llama cli -hf mlabonne/gemma-2b-GGUF:{{QUANT_TAG}}`,
		]);
	});

	it("llama.cpp embedding", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["llama.cpp"];
		const model: ModelData = {
			id: "ggml-org/embeddinggemma-300M-GGUF",
			tags: ["feature-extraction"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content).toEqual([
			`# Start a local OpenAI-compatible embeddings server:
llama serve -hf ggml-org/embeddinggemma-300M-GGUF:{{QUANT_TAG}} --embeddings`,
		]);
		expect(snippet.map((s) => s.title)).toContain("Use llmman");
		expect(snippet[snippet.length - 1].content).toEqual([
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
			`# Call the server using curl:
curl -X POST "http://127.0.0.1:17434/v1/embeddings" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "hf.co/ggml-org/embeddinggemma-300M-GGUF:{{QUANT_TAG}}",
		"input": "The quick brown fox jumps over the lazy dog"
	}'`,
		]);
	});

	it("llama.cpp decision model is not treated as an embedding model", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["llama.cpp"];
		const model: ModelData = {
			id: "ggml-org/Julia-1-GGUF",
			tags: ["feature-extraction", "decision-model"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content[0]).not.toContain("--embeddings");
	});

	it("vLLM conversational llm", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["vllm"];
		const model: ModelData = {
			id: "meta-llama/Llama-3.2-3B-Instruct",
			pipeline_tag: "text-generation",
			tags: ["conversational"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect((snippet[0].content as string[]).join("\n")).toEqual(`# Start the vLLM server:
vllm serve "meta-llama/Llama-3.2-3B-Instruct"
# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/chat/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "meta-llama/Llama-3.2-3B-Instruct",
		"messages": [
			{
				"role": "user",
				"content": "What is the capital of France?"
			}
		]
	}'`);
		expect(snippet.map((s) => s.title)).toEqual(["Install from pip and serve model", "Use llmman"]);
		expect(snippet[1].content).toEqual([
			`# Chat with the model in the terminal:
llmman run hf.co/meta-llama/Llama-3.2-3B-Instruct`,
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
		]);
	});

	it("vLLM non-conversational llm", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["vllm"];
		const model: ModelData = {
			id: "meta-llama/Llama-3.2-3B",
			tags: [""],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect((snippet[0].content as string[]).join("\n")).toEqual(`# Start the vLLM server:
vllm serve "meta-llama/Llama-3.2-3B"
# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "meta-llama/Llama-3.2-3B",
		"prompt": "Once upon a time,",
		"max_tokens": 512,
		"temperature": 0.5
	}'`);
	});

	it("vLLM conversational vlm", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["vllm"];
		const model: ModelData = {
			id: "meta-llama/Llama-3.2-11B-Vision-Instruct",
			pipeline_tag: "image-text-to-text",
			tags: ["conversational"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect((snippet[0].content as string[]).join("\n")).toEqual(`# Start the vLLM server:
vllm serve "meta-llama/Llama-3.2-11B-Vision-Instruct"
# Call the server using curl (OpenAI-compatible API):
curl -X POST "http://localhost:8000/v1/chat/completions" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "meta-llama/Llama-3.2-11B-Vision-Instruct",
		"messages": [
			{
				"role": "user",
				"content": [
					{
						"type": "text",
						"text": "Describe this image in one sentence."
					},
					{
						"type": "image_url",
						"image_url": {
							"url": "https://cdn.britannica.com/61/93061-050-99147DCE/Statue-of-Liberty-Island-New-York-Bay.jpg"
						}
					}
				]
			}
		]
	}'`);
	});

	it("pi", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["pi"];
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096, chat_template: "{% if tools %}" },
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content).toContain(`llama serve -hf bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}`);
		expect(snippet[1].setup).toContain("npm install -g @earendil-works/pi-coding-agent");
		expect(snippet[1].content).toContain('"baseUrl": "http://localhost:9931/v1"');
		expect(snippet[1].content).toContain(`"id": "bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}"`);
		expect(snippet[2].content).toContain("pi");
	});

	it("pi - mlx", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["pi"];
		const model: ModelData = {
			id: "mlx-community/Llama-3.2-3B-Instruct-mlx",
			tags: ["mlx", "conversational"],
			pipeline_tag: "text-generation",
			config: {
				tokenizer_config: {
					chat_template: "{% if tools %}...{% endif %}",
				},
			},
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].setup).toContain("uv tool install mlx-lm");
		expect(snippet[0].content).toContain('mlx_lm.server --model "mlx-community/Llama-3.2-3B-Instruct-mlx"');
		expect(snippet[1].setup).toContain("npm install -g @earendil-works/pi-coding-agent");
		expect(snippet[1].content).toContain('"baseUrl": "http://localhost:8080/v1"');
		expect(snippet[1].content).toContain('"id": "mlx-community/Llama-3.2-3B-Instruct-mlx"');
		expect(snippet[2].content).toContain("pi");
	});

	it("hermes-agent", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["hermes-agent"];
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096, chat_template: "{% if tools %}" },
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content).toContain(`llama serve -hf bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}`);
		expect(snippet[1].content).toContain("hermes config set model.provider custom");
		expect(snippet[1].content).toContain("hermes config set model.base_url http://127.0.0.1:9931/v1");
		expect(snippet[1].content).toContain(
			"hermes config set model.default bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}",
		);
		expect(snippet[2].content).toContain("hermes");
	});

	it("hermes-agent - mlx", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS["hermes-agent"];
		const model: ModelData = {
			id: "mlx-community/Llama-3.2-3B-Instruct-mlx",
			tags: ["mlx", "conversational"],
			pipeline_tag: "text-generation",
			config: {
				tokenizer_config: {
					chat_template: "{% if tools %}...{% endif %}",
				},
			},
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].setup).toContain("uv tool install mlx-lm");
		expect(snippet[1].content).toContain("hermes config set model.provider custom");
		expect(snippet[1].content).toContain("hermes config set model.base_url http://127.0.0.1:8080/v1");
		expect(snippet[1].content).toContain("hermes config set model.default mlx-community/Llama-3.2-3B-Instruct-mlx");
		expect(snippet[2].content).toContain("hermes");
	});

	it("openclaw", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS.openclaw;
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096, chat_template: "{% if tools %}" },
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].content).toContain(`llama serve -hf bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}`);
		expect(snippet[1].setup).toContain("npm install -g openclaw@latest");
		expect(snippet[1].content).toContain("openclaw onboard --non-interactive --mode local");
		expect(snippet[1].content).toContain("--auth-choice custom-api-key");
		expect(snippet[1].content).toContain("--custom-base-url http://127.0.0.1:9931/v1");
		expect(snippet[1].content).toContain('--custom-model-id "bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}"');
		expect(snippet[1].content).toContain("--custom-provider-id llama-cpp");
		expect(snippet[1].content).toContain("--custom-compatibility openai");
		expect(snippet[1].content).not.toContain("--custom-api-key");
		expect(snippet[1].content).toContain("--custom-text-input");
		expect(snippet[1].content).toContain("--accept-risk");
		expect(snippet[1].content).toContain("--skip-health");
		expect(snippet[2].content).toContain('openclaw agent --local --agent main --message "Hello from Hugging Face"');
	});

	it("openclaw - mlx", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS.openclaw;
		const model: ModelData = {
			id: "mlx-community/Llama-3.2-3B-Instruct-mlx",
			tags: ["mlx", "conversational"],
			pipeline_tag: "text-generation",
			config: {
				tokenizer_config: {
					chat_template: "{% if tools %}...{% endif %}",
				},
			},
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet[0].setup).toContain("uv tool install mlx-lm");
		expect(snippet[1].content).toContain("openclaw onboard --non-interactive --mode local");
		expect(snippet[1].content).toContain("--custom-base-url http://127.0.0.1:8080/v1");
		expect(snippet[1].content).toContain('--custom-model-id "mlx-community/Llama-3.2-3B-Instruct-mlx"');
		expect(snippet[1].content).toContain("--custom-provider-id mlx-lm");
		expect(snippet[1].content).toContain("--custom-text-input");
		expect(snippet[2].content).toContain('openclaw agent --local --agent main --message "Hello from Hugging Face"');
	});

	it("llmman GGUF chat", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096 },
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(snippet.map((s) => s.title)).toEqual([
			"Install (macOS, Linux)",
			"Install (Windows)",
			"Install from Homebrew",
		]);
		expect(snippet.map((s) => s.setup)).toEqual([
			"curl -fsSL https://llmmanorg.github.io/install.sh | sh",
			"irm https://llmmanorg.github.io/install.ps1 | iex",
			"brew install llmmanorg/tap/llmman",
		]);
		for (const s of snippet) {
			expect(s.content).toEqual([
				`# Chat with the model in the terminal:
llmman run hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:{{QUANT_TAG}}`,
				`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
			]);
		}
		expect(snippetFunc(model, "Llama-3.2-3B-Instruct-Q4_K_M.gguf")[0].content[0]).toContain(
			"llmman run hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M",
		);
	});

	it("llmman safetensors with vLLM/SGLang option", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "meta-llama/Llama-3.2-3B-Instruct",
			pipeline_tag: "text-generation",
			tags: ["conversational", "transformers"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Chat with the model in the terminal:
llmman run hf.co/meta-llama/Llama-3.2-3B-Instruct`,
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
			`# Serve safetensors models with SGLang instead of the default engine:
LLMMAN_SAFETENSORS_ENGINE=sglang llmman serve`,
		]);
	});

	it("llmman MLX model has no SGLang option", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "mlx-community/Llama-3.2-3B-Instruct-4bit",
			pipeline_tag: "text-generation",
			tags: ["mlx", "conversational"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Chat with the model in the terminal:
llmman run hf.co/mlx-community/Llama-3.2-3B-Instruct-4bit`,
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
		]);
	});

	it("llmman embedding", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "ggml-org/embeddinggemma-300M-GGUF",
			pipeline_tag: "feature-extraction",
			tags: ["gguf", "feature-extraction"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
			`# Call the server using curl:
curl -X POST "http://127.0.0.1:17434/v1/embeddings" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "hf.co/ggml-org/embeddinggemma-300M-GGUF:{{QUANT_TAG}}",
		"input": "The quick brown fox jumps over the lazy dog"
	}'`,
		]);
		expect(JSON.stringify(snippet)).not.toContain("llmman run");
	});

	it("llmman text-to-image GGUF", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "unsloth/FLUX.2-klein-9B-GGUF",
			pipeline_tag: "text-to-image",
			tags: ["gguf"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Generate with the model:
llmman run hf.co/unsloth/FLUX.2-klein-9B-GGUF "A manatee in a sunlit lagoon"`,
		]);
	});

	it("llmman text-to-video", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "unsloth/LTX-2.3-GGUF",
			pipeline_tag: "text-to-video",
			tags: ["gguf"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Generate with the model:
llmman run hf.co/unsloth/LTX-2.3-GGUF --video --seconds 2 "A manatee in a sunlit lagoon"`,
		]);
	});

	it("llmman text-to-audio", async () => {
		const { snippet: snippetFunc } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "unsloth/LTX-2.3-GGUF",
			pipeline_tag: "text-to-audio",
			tags: ["gguf"],
			inference: "",
		};

		expect(snippetFunc(model)[0].content).toEqual([
			`# Generate with the model:
llmman run hf.co/unsloth/LTX-2.3-GGUF --audio --seconds 3 "A manatee in a sunlit lagoon"`,
		]);
	});

	it("llmman diffusers text-to-image", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "black-forest-labs/FLUX.1-dev",
			pipeline_tag: "text-to-image",
			library_name: "diffusers",
			tags: ["diffusers", "safetensors"],
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippetFunc(model)[0].content).toEqual([
			`# Generate with the model:
llmman run hf.co/black-forest-labs/FLUX.1-dev "A manatee in a sunlit lagoon"`,
		]);
	});

	it("llmman speech-to-text", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "ggml-org/Voxtral-Mini-3B-2507-GGUF",
			pipeline_tag: "automatic-speech-recognition",
			tags: ["gguf"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
			`# Call the server using curl:
curl -X POST "http://127.0.0.1:17434/v1/audio/transcriptions" \\
	-F file=@audio.wav \\
	-F model="hf.co/ggml-org/Voxtral-Mini-3B-2507-GGUF:{{QUANT_TAG}}"`,
		]);
	});

	it("llmman text-to-speech", async () => {
		const { snippet: snippetFunc, displayOnModelPage } = LOCAL_APPS.llmman;
		const model: ModelData = {
			id: "ggml-org/Qwen3-TTS-GGUF",
			pipeline_tag: "text-to-speech",
			tags: ["gguf"],
			inference: "",
		};
		const snippet = snippetFunc(model);

		expect(displayOnModelPage(model)).toBe(true);
		expect(snippet[0].content).toEqual([
			`# Start a local Ollama, OpenAI and Anthropic compatible server:
llmman serve`,
			`# Call the server using curl:
curl -X POST "http://127.0.0.1:17434/v1/audio/speech" \\
	-H "Content-Type: application/json" \\
	--data '{
		"model": "hf.co/ggml-org/Qwen3-TTS-GGUF:{{QUANT_TAG}}",
		"input": "Hello from Hugging Face"
	}' \\
	--output speech.wav`,
		]);
	});

	it("llmman displayOnModelPage", async () => {
		const { displayOnModelPage } = LOCAL_APPS.llmman;
		const base = { id: "some-org/some-model", inference: "" };

		expect(displayOnModelPage({ ...base, tags: ["text-classification"], pipeline_tag: "text-classification" })).toBe(
			false,
		);
		expect(displayOnModelPage({ ...base, tags: ["conversational"], pipeline_tag: "text-generation" })).toBe(false);
		expect(displayOnModelPage({ ...base, tags: ["gguf"], pipeline_tag: "text-classification" })).toBe(false);
		expect(displayOnModelPage({ ...base, tags: [], pipeline_tag: "automatic-speech-recognition" })).toBe(false);
		expect(displayOnModelPage({ ...base, tags: [], pipeline_tag: "text-to-image", library_name: "transformers" })).toBe(
			false,
		);
		expect(displayOnModelPage({ ...base, tags: [], pipeline_tag: "text-to-audio", library_name: "diffusers" })).toBe(
			false,
		);
		expect(displayOnModelPage({ ...base, tags: ["gguf"], pipeline_tag: "text-to-image" })).toBe(true);
		expect(displayOnModelPage({ ...base, tags: [], pipeline_tag: "text-to-video", library_name: "diffusers" })).toBe(
			true,
		);
		expect(displayOnModelPage({ ...base, tags: ["gguf"], pipeline_tag: "automatic-speech-recognition" })).toBe(true);
		expect(displayOnModelPage({ ...base, tags: ["gguf"], pipeline_tag: "audio-text-to-text" })).toBe(true);
		expect(displayOnModelPage({ ...base, tags: ["gguf"], pipeline_tag: "text-to-speech" })).toBe(true);
		expect(displayOnModelPage({ ...base, tags: ["gguf"], pipeline_tag: "sentence-similarity" })).toBe(true);
		expect(
			displayOnModelPage({
				...base,
				tags: [],
				pipeline_tag: "text-generation",
				gguf: { total: 1, context_length: 4096 },
			}),
		).toBe(true);
	});

	it("atomic chat deeplink", async () => {
		const { displayOnModelPage, deeplink } = LOCAL_APPS["atomic-chat"];
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096 },
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
		expect(deeplink(model).href).toBe("atomic-chat://models/huggingface/bartowski/Llama-3.2-3B-Instruct-GGUF");
	});

	it("atomic chat deeplink - mlx", async () => {
		const { displayOnModelPage, deeplink } = LOCAL_APPS["atomic-chat"];
		const model: ModelData = {
			id: "mlx-community/Llama-3.2-3B-Instruct-4bit",
			tags: ["mlx", "conversational"],
			pipeline_tag: "text-generation",
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
		expect(deeplink(model).href).toBe("atomic-chat://models/huggingface/mlx-community/Llama-3.2-3B-Instruct-4bit");
	});

	it("atomic chat not shown for unrelated model", async () => {
		const { displayOnModelPage } = LOCAL_APPS["atomic-chat"];
		const model: ModelData = {
			id: "meta-llama/Llama-3.2-3B-Instruct",
			tags: ["conversational"],
			pipeline_tag: "text-generation",
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(false);
	});

	it("llama deeplink", async () => {
		const { displayOnModelPage, deeplink } = LOCAL_APPS["llama-app"];
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096 },
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
		expect(deeplink(model).href).toBe("llama://install?repo=bartowski/Llama-3.2-3B-Instruct-GGUF");
		expect(deeplink(model, "Llama-3.2-3B-Instruct-Q4_K_M.gguf").href).toBe(
			"llama://install?repo=bartowski/Llama-3.2-3B-Instruct-GGUF&quant=Q4_K_M",
		);
	});

	it("unsloth tagged model", async () => {
		const { displayOnModelPage, deeplink } = LOCAL_APPS.unsloth;
		const model: ModelData = {
			id: "some-user/my-unsloth-finetune",
			tags: ["unsloth", "conversational"],
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
		expect(deeplink(model, undefined).href).toBe("unsloth://open_from_hf?model=some-user%2Fmy-unsloth-finetune");
	});

	it("unsloth namespace gguf model", async () => {
		const { displayOnModelPage, deeplink } = LOCAL_APPS.unsloth;
		const model: ModelData = {
			id: "unsloth/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096 },
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
		expect(deeplink(model, undefined).href).toBe("unsloth://open_from_hf?model=unsloth%2FLlama-3.2-3B-Instruct-GGUF");
		expect(deeplink(model, "Llama-3.2-3B-Instruct-UD-Q4_K_XL.gguf").href).toBe(
			"unsloth://open_from_hf?model=unsloth%2FLlama-3.2-3B-Instruct-GGUF&file=Llama-3.2-3B-Instruct-UD-Q4_K_XL.gguf",
		);
	});

	it("non unsloth namespace gguf model", async () => {
		const { displayOnModelPage } = LOCAL_APPS.unsloth;
		const model: ModelData = {
			id: "dummy/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			gguf: { total: 1, context_length: 4096 },
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(true);
	});

	it("unsloth not shown for unrelated model", async () => {
		const { displayOnModelPage } = LOCAL_APPS.unsloth;
		const model: ModelData = {
			id: "meta-llama/Llama-3.2-3B-Instruct",
			tags: ["conversational"],
			inference: "",
		};

		expect(displayOnModelPage(model)).toBe(false);
	});

	it("links as a function", async () => {
		const model: ModelData = {
			id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
			tags: ["conversational"],
			inference: "",
		};
		const appWithFnLinks = {
			...LOCAL_APPS["llama.cpp"],
			links: (m: ModelData) => [{ label: "Releases", url: `https://github.com/${m.id}/releases` }],
		};

		expect(appWithFnLinks.links(model)).toEqual([
			{ label: "Releases", url: "https://github.com/bartowski/Llama-3.2-3B-Instruct-GGUF/releases" },
		]);
	});

	it("shell-quotes filepath in ollama and localai snippets", () => {
		const model: ModelData = {
			id: "user/model-GGUF",
			tags: ["gguf"],
			gguf: { total: 1, context_length: 4096 },
			inference: "",
		};

		expect(LOCAL_APPS.ollama.snippet(model, "model-Q4_K_M.gguf")).toBe(
			"ollama run hf.co/user/model-GGUF:model-Q4_K_M.gguf",
		);
		expect(LOCAL_APPS.ollama.snippet(model, "tiny;$(id)#.gguf")).toBe(
			"ollama run hf.co/user/model-GGUF:'tiny;$(id)#.gguf'",
		);
		expect(LOCAL_APPS.ollama.snippet(model, "tiny'$(id).gguf")).toBe(
			"ollama run hf.co/user/model-GGUF:'tiny'\\''$(id).gguf'",
		);

		const localAiDefault = LOCAL_APPS.localai.snippet(model);
		expect(localAiDefault[0].content).toContain("local-ai run huggingface://user/model-GGUF/{{GGUF_FILE}}");

		const localAiQuoted = LOCAL_APPS.localai.snippet(model, "tiny;$(id)#.gguf");
		expect(localAiQuoted[0].content).toContain("local-ai run huggingface://user/model-GGUF/'tiny;$(id)#.gguf'");
		expect(localAiQuoted[1].content).toContain("huggingface://user/model-GGUF/'tiny;$(id)#.gguf'");

		expect(LOCAL_APPS.lmstudio.deeplink(model, "a&b#c.gguf").href).toBe(
			"lmstudio://open_from_hf?model=user/model-GGUF&file=a%26b%23c.gguf",
		);
	});
});
