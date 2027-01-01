import type { ModelData, TransformersInfo } from "./model-data.js";
import type {
	WidgetExampleAssetInput,
	WidgetExampleTextInput,
	WidgetExampleSentenceSimilarityInput,
} from "./widget-example.js";
import { LIBRARY_TASK_MAPPING, REMOVED_IN_V5_TRANSFORMERS_PIPELINES } from "./library-to-tasks.js";
import { getModelInputSnippet } from "./snippets/inputs.js";
import type { ChatCompletionInputMessage } from "./tasks/index.js";
import { shellQuoteArg, stringifyMessages } from "./snippets/common.js";

const TAG_CUSTOM_CODE = "custom_code";

function nameWithoutNamespace(modelId: string): string {
	const splitted = modelId.split("/");
	return splitted.length === 1 ? splitted[0] : splitted[1];
}

// slice removes the surrounding quotes added by JSON.stringify; String() because card metadata can hold arrays, whose brackets would be sliced instead
const escapeStringForJson = (str: string): string => JSON.stringify(String(str)).slice(1, -1);

const isValidIdentifier = (str: string): boolean => /^[A-Za-z_]\w*$/.test(str);

//#region snippets

export const aadyaNeural = (model: ModelData): string[] => [
	`# Install from https://github.com/manasdutta04/aadya (train extras: torch)
from huggingface_hub import snapshot_download
from aadya_neural.torch_forecaster import AadyaM1Forecaster

weights = snapshot_download("${model.id}")
model = AadyaM1Forecaster(weights)
pmf = model.forecast([28, 30, 27], elapsed=0)`,
];

export const minicpmOcr = (model: ModelData): string[] => {
	const isGguf = !!model.gguf?.context_length;
	const backend = isGguf ? "llamacpp" : "vllm";
	const device = isGguf ? "cpu" : "cuda:0";
	const contextLength = isGguf ? 8192 : 40960;
	const guide = isGguf ? "llamacpp_deploy.md" : "vllm_deploy_en.md";
	const serviceSettings = isGguf
		? "# llama.cpp: load the model and vision projector; use --port 8080,\n# --alias minicpm-ocr, --ctx-size 8192, --parallel 1, --jinja --reasoning off."
		: "# vLLM: load the model above; use --port 8080,\n# --served-model-name minicpm-ocr and --max-model-len 40960.";
	const pipeline = isGguf
		? '{"queue_mode": "serial", "max_workers": 1, "render_workers": 1}'
		: '{"overlap_layout": True, "render_workers": 1}';

	return [
		`pip install "minicpm-ocr[all]" huggingface_hub

# Deploy ${model.id} as a recognition service before running the Python example:
# https://github.com/OpenBMB/MiniCPM-OCR/blob/main/docs/${guide}
${serviceSettings}
# Layout detection uses ${device}; recognition runs on the deployed service.`,
		`from importlib.resources import files
from pathlib import Path

from minicpmvocr import load_config, pipelined_run
from huggingface_hub import snapshot_download

layout_model = snapshot_download("PaddlePaddle/PP-DocLayoutV3")
cfg = load_config(
    str(files("minicpmvocr").joinpath("configs/minicpmvocr.yaml")),
    overrides={
        "input": {"file_path": str(Path("demo.png").resolve())},
        "engine": {
            "type": "${backend}",
            "server_url": "http://127.0.0.1:8080",
            "model_name": "minicpm-ocr",
            "max_model_len": ${contextLength},
        },
        "layout": {"model_dir": layout_model, "device": "${device}"},
        # Render PDFs in-process so this example also works without a main guard.
        "pipeline": ${pipeline},
    },
)
pipelined_run(cfg)`,
	];
};

export const adaSpeech = (model: ModelData): string[] => {
	if (model.pipeline_tag === "automatic-speech-recognition") {
		return [
			`pip install -U ada-speech`,
			`from ada.stt import Transcriber

stt = Transcriber("${model.id}")
print(stt.transcribe("recording.wav", language="ta").text)`,
		];
	}
	if (model.pipeline_tag === "translation") {
		// each translation model has one direction, named in its id
		const [direction, text] = model.id.includes("en-ta")
			? ["en-ta", "hello, how are you?"]
			: ["ta-en", "நாளை காலை வருகிறேன்"];
		return [
			`pip install -U "ada-speech[translate]"`,
			`from ada.mt import Translator

tr = Translator({"${direction}": "${model.id}"})
print(tr.translate("${text}"))`,
		];
	}
	return [
		`pip install -U "ada-speech[fix]"`,
		`from ada.fix import Fixer

fx = Fixer("${model.id}")
print(fx("hello how are you i am fine"))`,
	];
};

export const adapters = (model: ModelData): string[] => [
	`from adapters import AutoAdapterModel

model = AutoAdapterModel.from_pretrained("${escapeStringForJson(
		model.config?.adapter_transformers?.model_name ?? "<base-model-id>",
	)}")
model.load_adapter("${model.id}", set_active=True)`,
];

export const akeratos = (model: ModelData): string[] => {
	const dir = model.id.split("/").pop() ?? "model";
	return [
		`# Needs an Apple silicon Mac with macOS 14 or later
pip install akeratos huggingface_hub`,
		`hf download ${model.id} --local-dir ${dir}
bake generate ${dir} --prompt "The capital of France is"`,
	];
};

export const alkove = (model: ModelData): string[] => {
	const name = /^alkove-([a-z]+)-/.exec(model.id.split("/").pop() ?? "")?.[1] ?? "focus";
	return [
		`# pip install alkove
import alkove

models = alkove.Models.load(["${name}"])`,
	];
};

const allennlpUnknown = (model: ModelData) => [
	`import allennlp_models
from allennlp.predictors.predictor import Predictor

predictor = Predictor.from_path("hf://${model.id}")`,
];

const allennlpQuestionAnswering = (model: ModelData) => [
	`import allennlp_models
from allennlp.predictors.predictor import Predictor

predictor = Predictor.from_path("hf://${model.id}")
predictor_input = {"passage": "My name is Wolfgang and I live in Berlin", "question": "Where do I live?"}
predictions = predictor.predict_json(predictor_input)`,
];

export const allennlp = (model: ModelData): string[] => {
	if (model.tags.includes("question-answering")) {
		return allennlpQuestionAnswering(model);
	}
	return allennlpUnknown(model);
};

export const alphanovo = (model: ModelData): string[] => [
	`pip install alphanovo
hf download ${model.id} alphanovo.ckpt --local-dir checkpoints`,
	`alphanovo-inference \\
  inference.model.checkpoint=checkpoints/alphanovo.ckpt \\
  inference.peak_path=run.raw \\
  inference.output_path=outputs/run`,
];

export const araclip = (model: ModelData): string[] => [
	`from araclip import AraClip

model = AraClip.from_pretrained("${model.id}")`,
];

export const asimov = (model: ModelData): string[] => [
	`# Run the policy in a browser simulation of the Asimov 1 humanoid (no GPU needed)
git clone https://github.com/menloresearch/humanoid-policy-viewer
cd humanoid-policy-viewer
npm install
npm run hf ${model.id}`,
];

export const asteroid = (model: ModelData): string[] => [
	`from asteroid.models import BaseModel

model = BaseModel.from_pretrained("${model.id}")`,
];

export const audioseal = (model: ModelData): string[] => {
	const watermarkSnippet = `# Watermark Generator
from audioseal import AudioSeal

model = AudioSeal.load_generator("${model.id}")
# pass a tensor (tensor_wav) of shape (batch, channels, samples) and a sample rate
wav, sr = tensor_wav, 16000

watermark = model.get_watermark(wav, sr)
watermarked_audio = wav + watermark`;

	const detectorSnippet = `# Watermark Detector
from audioseal import AudioSeal

detector = AudioSeal.load_detector("${model.id}")

result, message = detector.detect_watermark(watermarked_audio, sr)`;
	return [watermarkSnippet, detectorSnippet];
};

function get_base_diffusers_model(model: ModelData): string {
	const baseModel = model.cardData?.base_model;
	// several base models can be listed (e.g. a LoRA trained for a base and its turbo variant). When an original checkpoint
	// and its Diffusers conversion are both listed (["Wan-AI/Wan2.1-I2V-14B-480P", "Wan-AI/Wan2.1-I2V-14B-480P-Diffusers"]),
	// only the conversion has a model_index.json that DiffusionPipeline can load; otherwise the first one is used
	const candidates = Array.isArray(baseModel) ? baseModel : baseModel ? [baseModel] : [];
	const chosen = candidates.find((id) => id.toLowerCase().endsWith("-diffusers")) ?? candidates[0];
	return escapeStringForJson(chosen ?? "fill-in-base-model");
}

function get_prompt_from_diffusers_model(model: ModelData): string | undefined {
	const prompt = (model.widgetData?.[0] as WidgetExampleTextInput | undefined)?.text ?? model.cardData?.instance_prompt;
	if (prompt) {
		return escapeStringForJson(prompt);
	}
}

export const basedecision = (model: ModelData): string[] => [
	`from basedecision import load_from_hub

model = load_from_hub("${model.id}")
result = model.choose(
    context="Please refund my purchase.",
    question="What does the customer request?",
    options=["Refund", "Delivery status", "Change address"],
)
print(result.answer)`,
];

export const ben2 = (model: ModelData): string[] => [
	`import requests
from PIL import Image
from ben2 import AutoModel

url = "https://huggingface.co/datasets/mishig/sample_images/resolve/main/teapot.jpg"
image = Image.open(requests.get(url, stream=True).raw)

model = AutoModel.from_pretrained("${model.id}")
model.to("cuda").eval()
foreground = model.inference(image)
`,
];

export const bertopic = (model: ModelData): string[] => [
	`from bertopic import BERTopic

model = BERTopic.load("${model.id}")`,
];

export const bm25s = (model: ModelData): string[] => [
	`from bm25s.hf import BM25HF

retriever = BM25HF.load_from_hub("${model.id}")`,
];

export const case_model = (): string[] => [
	`pip install git+https://github.com/SAP-samples/case`,
	`import pandas as pd
from case.embedding import CaseTransformer
X = pd.DataFrame({
    "job": ["Junior Data Scientist", "Senior Data Scientist", "Engineering Manager", "Product Executive"],
    "years_experience": [1.5, 10.0, 12.0, 14.0],
})
y = pd.Series([72000, 130000, 165000, 210000], name="income")
case_embedder = CaseTransformer()
X_enhanced = case_embedder.fit_transform(X, y)
# X_enhanced can now be fed to any tabular learner (e.g. TabICL)`,
];

export const chatterbox = (): string[] => [
	`# pip install chatterbox-tts
import torchaudio as ta
from chatterbox.tts import ChatterboxTTS

model = ChatterboxTTS.from_pretrained(device="cuda")

text = "Ezreal and Jinx teamed up with Ahri, Yasuo, and Teemo to take down the enemy's Nexus in an epic late-game pentakill."
wav = model.generate(text)
ta.save("test-1.wav", wav, model.sr)

# If you want to synthesize with a different voice, specify the audio prompt
AUDIO_PROMPT_PATH="YOUR_FILE.wav"
wav = model.generate(text, audio_prompt_path=AUDIO_PROMPT_PATH)
ta.save("test-2.wav", wav, model.sr)`,
];

export const chronos_forecasting = (model: ModelData): string[] => {
	const installSnippet = `pip install chronos-forecasting`;

	const exampleSnippet = `import pandas as pd
from chronos import BaseChronosPipeline

pipeline = BaseChronosPipeline.from_pretrained("${model.id}", device_map="cuda")

# Load historical data
context_df = pd.read_csv("https://autogluon.s3.us-west-2.amazonaws.com/datasets/timeseries/misc/AirPassengers.csv")

# Generate predictions
pred_df = pipeline.predict_df(
    context_df,
    prediction_length=36,  # Number of steps to forecast
    quantile_levels=[0.1, 0.5, 0.9],  # Quantiles for probabilistic forecast
    id_column="item_id",  # Column identifying different time series
    timestamp_column="Month",  # Column with datetime information
    target="#Passengers",  # Column(s) with time series values to predict
)`;

	return [installSnippet, exampleSnippet];
};

export const collectorvision = (model: ModelData): string[] => [
	`pip install git+https://github.com/HanClinto/CollectorVision huggingface_hub`,
	`from huggingface_hub import hf_hub_download
import collector_vision as cvg

checkpoint = hf_hub_download(repo_id="${model.id}", filename="model.onnx")

# Detector models, such as Cornelius:
detector = cvg.NeuralCornerDetector(checkpoint)

# Embedder models, such as Milo:
embedder = cvg.NeuralEmbedder(checkpoint)`,
];

export const colipri = (): string[] => {
	const installSnippet = `pip install colipri`;

	const exampleSnippet = `from colipri import get_model
from colipri import get_processor
from colipri import load_sample_ct
from colipri import ZeroShotImageClassificationPipeline

model = get_model().cuda()
processor = get_processor()
pipeline = ZeroShotImageClassificationPipeline(model, processor)

image = load_sample_ct()

pipeline(image, ["No lung nodules", "Lung nodules"])
`;

	return [installSnippet, exampleSnippet];
};

export const sap_rpt_one_oss = (): string[] => {
	const installSnippet = `pip install git+https://github.com/SAP-samples/sap-rpt-1-oss`;

	const classificationSnippet = `# Run a classification task
from sklearn.datasets import load_breast_cancer
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split

from sap_rpt_oss import SAP_RPT_OSS_Classifier

# Load sample data
X, y = load_breast_cancer(return_X_y=True)
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.5, random_state=42)

# Initialize a classifier, 8k context and 8-fold bagging gives best performance, reduce if running out of memory
clf = SAP_RPT_OSS_Classifier(max_context_size=8192, bagging=8)

clf.fit(X_train, y_train)

# Predict probabilities
prediction_probabilities = clf.predict_proba(X_test)
# Predict labels
predictions = clf.predict(X_test)
print("Accuracy", accuracy_score(y_test, predictions))`;

	const regressionsSnippet = `# Run a regression task
from sklearn.datasets import fetch_openml
from sklearn.metrics import r2_score
from sklearn.model_selection import train_test_split

from sap_rpt_oss import SAP_RPT_OSS_Regressor

# Load sample data
df = fetch_openml(data_id=531, as_frame=True)
X = df.data
y = df.target.astype(float)

# Train-test split
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.5, random_state=42)

# Initialize the regressor, 8k context and 8-fold bagging gives best performance, reduce if running out of memory
regressor = SAP_RPT_OSS_Regressor(max_context_size=8192, bagging=8)

regressor.fit(X_train, y_train)

# Predict on the test set
predictions = regressor.predict(X_test)

r2 = r2_score(y_test, predictions)
print("R² Score:", r2)`;
	return [installSnippet, classificationSnippet, regressionsSnippet];
};

export const cortiq = (model: ModelData): string[] => {
	const setup = `# one Rust binary, no additional dependencies
cargo install cortiq-cli   # or a prebuilt binary from github.com/infosave2007/cmf/releases
hf download ${model.id} --include "*.cmf" --local-dir .
ls *.cmf                   # some repos ship more than one quantization`;
	if (model.pipeline_tag === "text-to-image") {
		return [setup, `cortiq imagine FILE.cmf --prompt "a red fox in a snowy forest" --out fox.ppm`];
	}
	if (model.pipeline_tag === "text-to-video") {
		return [setup, `cortiq animate FILE.cmf --prompt "a corgi in a chef hat flipping a pancake" --out clip.avi`];
	}
	if (model.pipeline_tag === "text-to-audio") {
		return [
			setup,
			`cortiq music FILE.cmf --prompt "dream pop, warm analog synths, brushed drums" \\
  --lyrics "[verse] the tide came in and took the map" --seconds 20 --out song.wav`,
		];
	}
	return [
		setup,
		`cortiq run FILE.cmf --prompt "What is the capital of France?"`,
		`cortiq serve FILE.cmf --port 8080   # OpenAI-compatible server`,
	];
};

export const cuckoo_sph = (model: ModelData): string[] => {
	if (model.pipeline_tag === "automatic-speech-recognition") {
		return [
			`# pip install git+https://github.com/Nondual-Observer/cuckoo-runtime.git

from cuckoo_engine import CuckooModel

model = CuckooModel.from_pretrained("${model.id}")
result = model.transcribe("audio_16k.wav")
print(result.text)`,
		];
	}
	return [
		`# pip install "cuckoo-engine[llm] @ git+https://github.com/Nondual-Observer/cuckoo-runtime.git"

from cuckoo_engine import CuckooModel

model = CuckooModel.from_pretrained("${model.id}")
print(model.generate("What is the capital of France?"))`,
	];
};

export const cxr_foundation = (): string[] => [
	`# pip install git+https://github.com/Google-Health/cxr-foundation.git#subdirectory=python

# Load image as grayscale (Stillwaterising, CC0, via Wikimedia Commons)
import requests
from PIL import Image
from io import BytesIO
image_url = "https://upload.wikimedia.org/wikipedia/commons/c/c8/Chest_Xray_PA_3-8-2010.png"
img = Image.open(requests.get(image_url, headers={'User-Agent': 'Demo'}, stream=True).raw).convert('L')

# Run inference
from clientside.clients import make_hugging_face_client
cxr_client = make_hugging_face_client('cxr_model')
print(cxr_client.get_image_embeddings_from_images([img]))`,
];

export const imrnns = (model: ModelData): string[] => {
	// Other IMRNNs repositories may not use the canonical checkpoint layout.
	if (model.id.toLowerCase() !== "yashsaxena21/imrnns") {
		return [];
	}

	return [
		`# pip install imrnns

from imrnns import IMRNNAdapter

adapter = IMRNNAdapter.from_pretrained(
    repo_id="yashsaxena21/IMRNNs",
    encoder="minilm",
    dataset="scifact",
    device="cpu",
)`,
	];
};

export const depth_anything_v2 = (model: ModelData): string[] => {
	let encoder: string;
	let features: string;
	let out_channels: string;

	encoder = "<ENCODER>";
	features = "<NUMBER_OF_FEATURES>";
	out_channels = "<OUT_CHANNELS>";

	if (model.id === "depth-anything/Depth-Anything-V2-Small") {
		encoder = "vits";
		features = "64";
		out_channels = "[48, 96, 192, 384]";
	} else if (model.id === "depth-anything/Depth-Anything-V2-Base") {
		encoder = "vitb";
		features = "128";
		out_channels = "[96, 192, 384, 768]";
	} else if (model.id === "depth-anything/Depth-Anything-V2-Large") {
		encoder = "vitl";
		features = "256";
		out_channels = "[256, 512, 1024, 1024]";
	}

	return [
		`
# Install from https://github.com/DepthAnything/Depth-Anything-V2

# Load the model and infer depth from an image
import cv2
import torch
from huggingface_hub import hf_hub_download

from depth_anything_v2.dpt import DepthAnythingV2

# instantiate the model
model = DepthAnythingV2(encoder="${encoder}", features=${features}, out_channels=${out_channels})

# load the weights
filepath = hf_hub_download(repo_id="${model.id}", filename="depth_anything_v2_${encoder}.pth", repo_type="model")
state_dict = torch.load(filepath, map_location="cpu")
model.load_state_dict(state_dict)
model.eval()

raw_img = cv2.imread("your/image/path")
depth = model.infer_image(raw_img) # HxW raw depth map in numpy
    `,
	];
};

export const depth_pro = (model: ModelData): string[] => {
	const installSnippet = `# Download checkpoint
pip install huggingface_hub
hf download ${model.id} --local-dir checkpoints`;

	const inferenceSnippet = `import depth_pro

# Load model and preprocessing transform
model, transform = depth_pro.create_model_and_transforms()
model.eval()

# Load and preprocess an image.
image, _, f_px = depth_pro.load_rgb("example.png")
image = transform(image)

# Run inference.
prediction = model.infer(image, f_px=f_px)

# Results: 1. Depth in meters
depth = prediction["depth"]
# Results: 2. Focal length in pixels
focallength_px = prediction["focallength_px"]`;

	return [installSnippet, inferenceSnippet];
};

export const derm_foundation = (): string[] => [
	`from huggingface_hub import from_pretrained_keras
import tensorflow as tf, requests

# Load and format input
IMAGE_URL = "https://storage.googleapis.com/dx-scin-public-data/dataset/images/3445096909671059178.png"
input_tensor = tf.train.Example(
    features=tf.train.Features(
        feature={
            "image/encoded": tf.train.Feature(
                bytes_list=tf.train.BytesList(value=[requests.get(IMAGE_URL, stream=True).content])
            )
        }
    )
).SerializeToString()

# Load model and run inference
loaded_model = from_pretrained_keras("google/derm-foundation")
infer = loaded_model.signatures["serving_default"]
print(infer(inputs=tf.constant([input_tensor])))`,
];

export const dia = (model: ModelData): string[] => [
	`import soundfile as sf
from dia.model import Dia

model = Dia.from_pretrained("${model.id}")
text = "[S1] Dia is an open weights text to dialogue model. [S2] You get full control over scripts and voices. [S1] Wow. Amazing. (laughs) [S2] Try it now on Git hub or Hugging Face."
output = model.generate(text)

sf.write("simple.mp3", output, 44100)`,
];

export const dia2 = (model: ModelData): string[] => [
	`from dia2 import Dia2, GenerationConfig, SamplingConfig

dia = Dia2.from_repo("${model.id}", device="cuda", dtype="bfloat16")
config = GenerationConfig(
    cfg_scale=2.0,
    audio=SamplingConfig(temperature=0.8, top_k=50),
    use_cuda_graph=True,
)
result = dia.generate("[S1] Hello Dia2!", config=config, output_wav="hello.wav", verbose=True)
`,
];

export const describe_anything = (model: ModelData): string[] => [
	`# pip install git+https://github.com/NVlabs/describe-anything
from huggingface_hub import snapshot_download
from dam import DescribeAnythingModel

snapshot_download("${model.id}", local_dir="checkpoints")

dam = DescribeAnythingModel(
	model_path="checkpoints",
	conv_mode="v1",
	prompt_mode="focal_prompt",
)`,
];

export const dew = (model: ModelData): string[] => {
	if (model.pipeline_tag === "text-to-image") {
		return [
			`# pip install dewml --extra-index-url https://pypi.dewml.dev/simple
import dew

pipe = dew.pipeline("${model.id}")
images = pipe(["a red fox in a snowy forest"], steps=20, key=0).host().images`,
		];
	}
	return [
		`# pip install dewml --extra-index-url https://pypi.dewml.dev/simple
import dew

task = dew.pipeline("${model.id}")`,
	];
};

const diffusers_install = "pip install -U diffusers transformers accelerate";

const diffusersDefaultPrompt = "Astronaut in a jungle, cold color palette, muted colors, detailed, 8k";

const diffusersImg2ImgDefaultPrompt = "Turn this cat into a dog";

const diffusersVideoDefaultPrompt = "A man with short gray hair plays a red electric guitar.";

const diffusers_default = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${model.id}", dtype=torch.bfloat16, device_map="cuda")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersDefaultPrompt}"
image = pipe(prompt).images[0]`,
];

const diffusers_image_to_image = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline
from diffusers.utils import load_image

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${model.id}", dtype=torch.bfloat16, device_map="cuda")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersImg2ImgDefaultPrompt}"
input_image = load_image("https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/diffusers/cat.png")

image = pipe(image=input_image, prompt=prompt).images[0]`,
];

const diffusers_image_to_video = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline
from diffusers.utils import load_image, export_to_video

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${model.id}", dtype=torch.bfloat16, device_map="cuda")
pipe.to("cuda")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersVideoDefaultPrompt}"
image = load_image(
    "https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/diffusers/guitar-man.png"
)

output = pipe(image=image, prompt=prompt).frames[0]
export_to_video(output, "output.mp4")`,
];

const diffusers_controlnet = (model: ModelData) => [
	`from diffusers import ControlNetModel, StableDiffusionControlNetPipeline

controlnet = ControlNetModel.from_pretrained("${model.id}")
pipe = StableDiffusionControlNetPipeline.from_pretrained(
	"${get_base_diffusers_model(model)}", controlnet=controlnet
)`,
];

const diffusers_lora = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${get_base_diffusers_model(model)}", dtype=torch.bfloat16, device_map="cuda")
pipe.load_lora_weights("${model.id}")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersDefaultPrompt}"
image = pipe(prompt).images[0]`,
];

const diffusers_lora_image_to_image = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline
from diffusers.utils import load_image

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${get_base_diffusers_model(model)}", dtype=torch.bfloat16, device_map="cuda")
pipe.load_lora_weights("${model.id}")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersImg2ImgDefaultPrompt}"
input_image = load_image("https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/diffusers/cat.png")

image = pipe(image=input_image, prompt=prompt).images[0]`,
];

const diffusers_lora_text_to_video = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline
from diffusers.utils import export_to_video

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${get_base_diffusers_model(model)}", dtype=torch.bfloat16, device_map="cuda")
pipe.load_lora_weights("${model.id}")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersVideoDefaultPrompt}"

output = pipe(prompt=prompt).frames[0]
export_to_video(output, "output.mp4")`,
];

const diffusers_lora_image_to_video = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline
from diffusers.utils import load_image, export_to_video

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${get_base_diffusers_model(model)}", dtype=torch.bfloat16, device_map="cuda")
pipe.load_lora_weights("${model.id}")

prompt = "${get_prompt_from_diffusers_model(model) ?? diffusersVideoDefaultPrompt}"
input_image = load_image("https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/diffusers/guitar-man.png")

output = pipe(image=input_image, prompt=prompt).frames[0]
export_to_video(output, "output.mp4")`,
];

const diffusers_textual_inversion = (model: ModelData) => [
	`import torch
from diffusers import DiffusionPipeline

# switch to "mps" for apple devices
pipe = DiffusionPipeline.from_pretrained("${get_base_diffusers_model(model)}", dtype=torch.bfloat16, device_map="cuda")
pipe.load_textual_inversion("${model.id}")`,
];

const diffusers_flux_fill = (model: ModelData) => [
	`import torch
from diffusers import FluxFillPipeline
from diffusers.utils import load_image

image = load_image("https://huggingface.co/datasets/diffusers/diffusers-images-docs/resolve/main/cup.png")
mask = load_image("https://huggingface.co/datasets/diffusers/diffusers-images-docs/resolve/main/cup_mask.png")

# switch to "mps" for apple devices
pipe = FluxFillPipeline.from_pretrained("${model.id}", dtype=torch.bfloat16, device_map="cuda")
image = pipe(
    prompt="a white paper cup",
    image=image,
    mask_image=mask,
    height=1632,
    width=1232,
    guidance_scale=30,
    num_inference_steps=50,
    max_sequence_length=512,
    generator=torch.Generator("cpu").manual_seed(0)
).images[0]
image.save(f"flux-fill-dev.png")`,
];

const diffusers_inpainting = (model: ModelData) => [
	`import torch
from diffusers import AutoPipelineForInpainting
from diffusers.utils import load_image

# switch to "mps" for apple devices
pipe = AutoPipelineForInpainting.from_pretrained("${model.id}", dtype=torch.float16, device_map="cuda")

img_url = "https://raw.githubusercontent.com/CompVis/latent-diffusion/main/data/inpainting_examples/overture-creations-5sI6fQgYIuo.png"
mask_url = "https://raw.githubusercontent.com/CompVis/latent-diffusion/main/data/inpainting_examples/overture-creations-5sI6fQgYIuo_mask.png"

image = load_image(img_url).resize((1024, 1024))
mask_image = load_image(mask_url).resize((1024, 1024))

prompt = "a tiger sitting on a park bench"
generator = torch.Generator(device="cuda").manual_seed(0)

image = pipe(
  prompt=prompt,
  image=image,
  mask_image=mask_image,
  guidance_scale=8.0,
  num_inference_steps=20,  # steps between 15 and 30 work well for us
  strength=0.99,  # make sure to use \`strength\` below 1.0
  generator=generator,
).images[0]`,
];

export const diffusers = (model: ModelData): string[] => {
	// the Hub emits pipeline class tags as `diffusers:<ClassName>`; bare names are kept for manually added tags
	const hasPipelineClass = (className: string): boolean =>
		model.tags.includes(`diffusers:${className}`) ||
		model.tags.includes(className) ||
		model.config?.diffusers?._class_name === className;

	let codeSnippets: string[];
	if (hasPipelineClass("StableDiffusionInpaintPipeline") || hasPipelineClass("StableDiffusionXLInpaintPipeline")) {
		codeSnippets = diffusers_inpainting(model);
	} else if (model.tags.includes("controlnet")) {
		codeSnippets = diffusers_controlnet(model);
	} else if (model.tags.includes("lora")) {
		if (model.pipeline_tag === "image-to-image") {
			codeSnippets = diffusers_lora_image_to_image(model);
		} else if (model.pipeline_tag === "image-to-video") {
			codeSnippets = diffusers_lora_image_to_video(model);
		} else if (model.pipeline_tag === "text-to-video") {
			codeSnippets = diffusers_lora_text_to_video(model);
		} else {
			codeSnippets = diffusers_lora(model);
		}
	} else if (model.tags.includes("textual_inversion")) {
		codeSnippets = diffusers_textual_inversion(model);
	} else if (hasPipelineClass("FluxFillPipeline")) {
		codeSnippets = diffusers_flux_fill(model);
	} else if (model.pipeline_tag === "image-to-video") {
		codeSnippets = diffusers_image_to_video(model);
	} else if (model.pipeline_tag === "image-to-image") {
		codeSnippets = diffusers_image_to_image(model);
	} else {
		codeSnippets = diffusers_default(model);
	}

	return [diffusers_install, ...codeSnippets];
};

export const diffusionkit = (model: ModelData): string[] => {
	const sd3Snippet = `# Pipeline for Stable Diffusion 3
from diffusionkit.mlx import DiffusionPipeline

pipeline = DiffusionPipeline(
	shift=3.0,
	use_t5=False,
	model_version="${model.id}",
	low_memory_mode=True,
	a16=True,
	w16=True,
)`;

	const fluxSnippet = `# Pipeline for Flux
from diffusionkit.mlx import FluxPipeline

pipeline = FluxPipeline(
  shift=1.0,
  model_version="${model.id}",
  low_memory_mode=True,
  a16=True,
  w16=True,
)`;

	const generateSnippet = `# Image Generation
HEIGHT = 512
WIDTH = 512
NUM_STEPS = ${model.tags.includes("flux") ? 4 : 50}
CFG_WEIGHT = ${model.tags.includes("flux") ? 0 : 5}

image, _ = pipeline.generate_image(
  "a photo of a cat",
  cfg_weight=CFG_WEIGHT,
  num_steps=NUM_STEPS,
  latent_size=(HEIGHT // 8, WIDTH // 8),
)`;

	const pipelineSnippet = model.tags.includes("flux") ? fluxSnippet : sd3Snippet;

	return [pipelineSnippet, generateSnippet];
};

export const cartesia_pytorch = (model: ModelData): string[] => [
	`# The cartesia-pytorch package on PyPI ships no code: clone the repo and put its cartesia-pytorch folder on PYTHONPATH
# (it needs an Ampere or newer CUDA GPU, torch 2.4, mamba-ssm 2.2.2 and flash-attn 2.6.3)
# git clone https://github.com/cartesia-ai/edge && export PYTHONPATH="$PWD/edge/cartesia-pytorch:$PYTHONPATH"
from cartesia_pytorch.Rene import ReneLMHeadModel
from transformers import AutoTokenizer

model = ReneLMHeadModel.from_pretrained("${model.id}").half().cuda()
tokenizer = AutoTokenizer.from_pretrained("allenai/OLMo-1B-hf")

in_message = ["Rene Descartes was"]
inputs = tokenizer(in_message, return_tensors="pt")

outputs = model.generate(inputs.input_ids.cuda(), max_length=50, top_k=100, top_p=0.99)
out_message = tokenizer.batch_decode(outputs, skip_special_tokens=True)[0]

print(out_message)`,
];

export const cartesia_mlx = (model: ModelData): string[] => [
	`import mlx.core as mx
import cartesia_mlx as cmx

model = cmx.from_pretrained("${model.id}")
model.set_dtype(mx.float32)

prompt = "Rene Descartes was"

for text in model.generate(
    prompt,
    max_tokens=500,
    eval_every_n=5,
    verbose=True,
    top_p=0.99,
    temperature=0.85,
):
    print(text, end="", flush=True)
`,
];

export const easydetect = (model: ModelData): string[] => {
	// the picture of the model card's widget, or one of the Hub's sample pictures
	const picture =
		(model.widgetData?.[0] as WidgetExampleAssetInput | undefined)?.src ??
		"https://huggingface.co/datasets/mishig/sample_images/resolve/main/savanna.jpg";
	return [
		`pip install -U easydetect`,
		`from easydetect import Detector

# the model this repository's config.json names (or hf:${model.id}/<file>.onnx)
model = Detector("hf:${model.id}")
result = model("${escapeStringForJson(picture)}")[0]
result.save("result.jpg")
print(result.summary())`,
	];
};

export const edsnlp = (model: ModelData): string[] => {
	const packageName = nameWithoutNamespace(model.id).replaceAll("-", "_");
	return [
		`# Load it from the Hub directly
import edsnlp
nlp = edsnlp.load("${model.id}")
`,
		`# Or install it as a package
!pip install git+https://huggingface.co/${model.id}

# and import it as a module
import ${packageName}

nlp = ${packageName}.load()  # or edsnlp.load("${packageName}")
`,
	];
};

export const espnetTTS = (model: ModelData): string[] => [
	`from espnet2.bin.tts_inference import Text2Speech

model = Text2Speech.from_pretrained("${model.id}")

speech, *_ = model("text to generate speech from")`,
];

export const espnetASR = (model: ModelData): string[] => [
	`import soundfile
from espnet2.bin.asr_inference import Speech2Text

model = Speech2Text.from_pretrained(
  "${model.id}"
)

speech, rate = soundfile.read("speech.wav")
text, *_ = model(speech)[0]`,
];

const espnetUnknown = () => [`unknown model type (must be text-to-speech or automatic-speech-recognition)`];

export const espnet = (model: ModelData): string[] => {
	if (model.tags.includes("text-to-speech")) {
		return espnetTTS(model);
	} else if (model.tags.includes("automatic-speech-recognition")) {
		return espnetASR(model);
	}
	return espnetUnknown();
};

export const fairseq = (model: ModelData): string[] => [
	`from fairseq.checkpoint_utils import load_model_ensemble_and_task_from_hf_hub

models, cfg, task = load_model_ensemble_and_task_from_hf_hub(
    "${model.id}"
)`,
];

export const flair = (model: ModelData): string[] => [
	`from flair.data import Sentence
from flair.models import SequenceTagger

tagger = SequenceTagger.load("${model.id}")

sentence = Sentence("George Washington went to Washington.")
tagger.predict(sentence)
print(sentence)`,
];

export const flexray = (model: ModelData): string[] => [
	`pip install flexray`,
	`from fxr.inference import FleXraySegmenter

segmenter = FleXraySegmenter.from_pretrained("${model.id}")
prediction = segmenter.predict("image.png", threshold=0.5)
masks = prediction.masks`,
];

export const flextab = (): string[] => {
	const installSnippet = `pip install git+https://github.com/SAP-samples/flextab`;

	const classificationSnippet = `# Run a classification task
from sklearn.datasets import load_breast_cancer
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split

from flextab import FlexTabClassifier

# Load sample data
X, y = load_breast_cancer(return_X_y=True)
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.5, random_state=42)

# Initialize a classifier, 8k context and 8-fold bagging gives best performance, reduce if running out of memory
clf = FlexTabClassifier(max_context_size=8192, bagging=8)

clf.fit(X_train, y_train)

# Predict probabilities
prediction_probabilities = clf.predict_proba(X_test)
# Predict labels
predictions = clf.predict(X_test)
print("Accuracy", accuracy_score(y_test, predictions))`;

	const regressionsSnippet = `# Run a regression task
from sklearn.datasets import fetch_openml
from sklearn.metrics import r2_score
from sklearn.model_selection import train_test_split

from flextab import FlexTabRegressor

# Load sample data
df = fetch_openml(data_id=531, as_frame=True)
X = df.data
y = df.target.astype(float)

# Train-test split
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.5, random_state=42)

# Initialize the regressor, 8k context and 8-fold bagging gives best performance, reduce if running out of memory
regressor = FlexTabRegressor(max_context_size=8192, bagging=8)

regressor.fit(X_train, y_train)

# Predict on the test set
predictions = regressor.predict(X_test)

r2 = r2_score(y_test, predictions)
print("R² Score:", r2)`;

	const matchingSnippet = `# Run a matching task
from sklearn.metrics import accuracy_score, roc_auc_score

from flextab import FlexTabMatcher
from flextab.utils.test_utils import load_febrl4

left_train, left_test, right_train, right_test, y_train, y_test = load_febrl4()

matcher = FlexTabMatcher(max_context_size=8192, bagging=1)
matcher.fit(left_train, right_train, y_train)
predictions = matcher.predict(left_test, right_test)
print(f'Accuracy {accuracy_score(y_test, predictions):.2%}')
# Probabilities (e.g. for thresholding or AUROC):
# probas = matcher.predict_proba_matching(left_test, right_test)
# print(f'AUROC {roc_auc_score(y_test, probas[:, 1]):.2%}')`;
	return [installSnippet, classificationSnippet, regressionsSnippet, matchingSnippet];
};

export const flide = (model: ModelData): string[] => [
	`# Install Flide and serve the model on localhost:8000
pip install flide torchvision
flide serve --model ${model.id}`,
	`# Ask a yes/no question and a choice question about one support ticket
curl http://localhost:8000/v1/systemone \\
  -H "Content-Type: application/json" \\
  -d '{
    "state": {"ticket": "I was charged twice for order 4471 and the refund page shows an error."},
    "questions": {
      "refund": {"type": "noul", "instructions": "The customer wants money back"},
      "team": {"type": "choice", "instructions": "Which team should handle this ticket?",
               "criteria": {"billing": "billing", "tech": "technical support", "shipping": "shipping"}}
    }
  }'
# answers.refund.noul is the probability of yes, answers.team.probabilities has one per option`,
];

export const fse = (model: ModelData): string[] => {
	if (model.config?.model_type === "fse") {
		return [
			`pip install "fse>=2.0"`,
			`from fse import Encoder

encoder = Encoder.from_pretrained("${model.id}")
vectors = encoder.encode(["A sentence.", "Another sentence."])`,
		];
	}
	return [
		`pip install "fse<2"`,
		`from fse import SIF, IndexedList, Vectors

vectors = Vectors.from_pretrained("${nameWithoutNamespace(model.id)}")
model = SIF(vectors)
sentences = IndexedList([["hello", "world"], ["fast", "sentence", "embeddings"]])
model.train(sentences)
vector = model.sv[0]`,
	];
};

export const funasr = (model: ModelData): string[] => {
	// The offline AutoModel example needs a standalone PyTorch checkpoint.
	const unsupported = [
		"funasr/Paraformer-large", // ONNX only
		"funasr/paraformer-zh-streaming", // needs chunked decoding
		"felixmurraytang/wuxue-nano-lora", // adapter only
		"lvmmai2/asrtools-models", // multiple models in subdirectories
		"manateelazycat/paraformer-zh-trt-hf", // TensorRT engines
	];
	if (model.pipeline_tag !== "automatic-speech-recognition" || unsupported.includes(model.id)) {
		return [];
	}

	const hasExample = [
		"FunAudioLLM/SenseVoiceSmall",
		"FunAudioLLM/Fun-ASR-Nano-2512",
		"FunAudioLLM/Fun-ASR-MLT-Nano-2512",
	].includes(model.id);
	const audio = hasExample ? 'f"{model.model_path}/example/en.mp3"' : '"audio.wav"';
	return [
		`# pip install torch torchaudio funasr
from funasr import AutoModel

model = AutoModel(model="${model.id}", hub="hf", device="cpu")
audio = ${audio}
result = model.generate(input=audio)
print(result[0]["text"])`,
	];
};

export const gapiring = (model: ModelData): string[] => [
	`# pip install "gapiring>=0.2.1"
from gapiring import Gapiring

tts = Gapiring(repo_id="${model.id}")
tts.save("output.wav", "Assalomu alaykum! Namuna kompaniyasining virtual yordamchisiman, sizga qanday yordam bera olaman?")`,
];

export const gaussianformer = (model: ModelData): string[] => [
	`# pip install "gaussianformer @ git+https://github.com/SVLwoof/gaussianformer"
from gaussianformer import GaussianFormerRenderingPipeline, load_ply

pipeline = GaussianFormerRenderingPipeline.from_pretrained("${model.id}").to("cuda")
gaussians = load_ply("object.ply")  # 3D Gaussian Splatting PLY -> [N, 14]`,
];

export const gliner = (model: ModelData): string[] => [
	`from gliner import GLiNER

model = GLiNER.from_pretrained("${model.id}")

text = "Cristiano Ronaldo dos Santos Aveiro was born on 5 February 1985 in Funchal, Madeira, Portugal."
labels = ["person", "date", "location"]

entities = model.predict_entities(text, labels)
for entity in entities:
    print(entity["text"], "=>", entity["label"])`,
];

export const gliner2 = (model: ModelData): string[] => [
	`from gliner2 import AutoExtractor

extractor = AutoExtractor.from_pretrained("${model.id}")

# Extract entities
text = "Apple CEO Tim Cook announced iPhone 15 in Cupertino yesterday."
result = extractor.extract_entities(text, ["company", "person", "product", "location"])

print(result)`,
];

export const indextts = (model: ModelData): string[] => [
	`# Download model
from huggingface_hub import snapshot_download

snapshot_download("${model.id}", local_dir="checkpoints")

from indextts.infer import IndexTTS

# Ensure config.yaml is present in the checkpoints directory
tts = IndexTTS(model_dir="checkpoints", cfg_path="checkpoints/config.yaml")

voice = "path/to/your/reference_voice.wav"  # Path to the voice reference audio file
text = "Hello, how are you?"
output_path = "output_index.wav"

tts.infer(voice, text, output_path)`,
];

export const htrflow = (model: ModelData): string[] => [
	`# CLI usage
# see docs: https://ai-riksarkivet.github.io/htrflow/latest/getting_started/quick_start.html
htrflow pipeline <path/to/pipeline.yaml> <path/to/image>`,
	`# Python usage
from htrflow.pipeline.pipeline import Pipeline
from htrflow.pipeline.steps import Task
from htrflow.models.framework.model import ModelClass

pipeline = Pipeline(
    [
        Task(
            ModelClass, {"model": "${model.id}"}, {}
        ),
    ])`,
];

export const jev_style = (model: ModelData): string[] => {
	let setup = `pip install "jev-style[torch]"`;
	if (model.tags.includes("mlx")) {
		setup = `# Apple silicon
pip install "jev-style[mlx]"`;
	} else if (model.tags.includes("gguf")) {
		setup = `pip install jev-style
# GGUF builds score through llama.cpp: build the jev-score binary once
hf download ${model.id} build_jev_score.sh jev_score.cpp --local-dir jev-score
export JEV_SCORE_BIN=$(sh jev-score/build_jev_score.sh /path/to/llama.cpp | tail -n 1)`;
	}
	return [
		setup,
		`from jev_style import JevStyle, noul, choice

js = JevStyle.from_pretrained("${model.id}")
out = js.decide("I was charged twice for one order.", {
    "billing": noul("This message is about billing."),
    "team": choice("Which team should handle it?", ["billing", "shipping", "tech"]),
})
print(out["answers"]["team"]["choice"])`,
	];
};

export const keras = (model: ModelData): string[] => [
	`# !pip install -U keras tensorflow huggingface_hub
# Keras needs TensorFlow installed to read "hf://" paths, so the tensorflow backend is selected here;
# "jax" and "torch" also work for computation once TensorFlow is installed.
import os
os.environ["KERAS_BACKEND"] = "tensorflow"

import keras

model = keras.saving.load_model("hf://${model.id}")
`,
];

export const zeromodels = (model: ModelData): string[] => [
	`# pip install -U zeromodels
# ZeroModels is pure Keras 3, so pick a backend: "jax", "torch" or "tensorflow".
import os
os.environ["KERAS_BACKEND"] = "jax"

from zeromodels import AutoZModel

# AutoZModel reads the repo's model_type and loads the matching class.
# For a task head use the matching loader, e.g. AutoZMImageClassify / AutoZMDetect /
# AutoZMSemanticSegment / AutoZMTextGenerate (see zeromodels.auto).
model = AutoZModel.from_weights("${model.id}")
`,
];

const _keras_hub_causal_lm = (modelId: string): string => `
import keras_hub

# Load CausalLM model (optional: use half precision for inference)
causal_lm = keras_hub.models.CausalLM.from_preset("hf://${modelId}", dtype="bfloat16")
causal_lm.compile(sampler="greedy")  # (optional) specify a sampler

# Generate text
causal_lm.generate("Keras: deep learning for", max_length=64)
`;

const _keras_hub_text_to_image = (modelId: string): string => `
import keras_hub

# Load TextToImage model (optional: use half precision for inference)
text_to_image = keras_hub.models.TextToImage.from_preset("hf://${modelId}", dtype="bfloat16")

# Generate images with a TextToImage model.
text_to_image.generate("Astronaut in a jungle")
`;

const _keras_hub_text_classifier = (modelId: string): string => `
import keras_hub

# Load TextClassifier model
text_classifier = keras_hub.models.TextClassifier.from_preset(
    "hf://${modelId}",
    num_classes=2,
)
# Fine-tune
text_classifier.fit(x=["Thilling adventure!", "Total snoozefest."], y=[1, 0])
# Classify text
text_classifier.predict(["Not my cup of tea."])
`;

const _keras_hub_image_classifier = (modelId: string): string => `
import keras_hub
import keras

# Load ImageClassifier model
image_classifier = keras_hub.models.ImageClassifier.from_preset(
    "hf://${modelId}",
    num_classes=2,
)
# Fine-tune
image_classifier.fit(
    x=keras.random.randint((32, 64, 64, 3), 0, 256),
    y=keras.random.randint((32, 1), 0, 2),
)
# Classify image
image_classifier.predict(keras.random.randint((1, 64, 64, 3), 0, 256))
`;

const _keras_hub_tasks_with_example = {
	CausalLM: _keras_hub_causal_lm,
	TextToImage: _keras_hub_text_to_image,
	TextClassifier: _keras_hub_text_classifier,
	ImageClassifier: _keras_hub_image_classifier,
};

const _keras_hub_task_without_example = (task: string, modelId: string): string => `
import keras_hub

# Create a ${task} model
task = keras_hub.models.${task}.from_preset("hf://${modelId}")
`;

const _keras_hub_generic_backbone = (modelId: string): string => `
import keras_hub

# Create a Backbone model unspecialized for any task
backbone = keras_hub.models.Backbone.from_preset("hf://${modelId}")
`;

export const keras_hub = (model: ModelData): string[] => {
	const modelId = model.id;
	// interpolated as a Python class name, so a non-identifier is treated as absent
	const tasks = (model.config?.keras_hub?.tasks ?? []).filter(isValidIdentifier);

	const snippets: string[] = [];

	// First, generate tasks with examples
	for (const [task, snippet] of Object.entries(_keras_hub_tasks_with_example)) {
		if (tasks.includes(task)) {
			snippets.push(snippet(modelId));
		}
	}
	// Then, add remaining tasks
	for (const task of tasks) {
		if (!Object.keys(_keras_hub_tasks_with_example).includes(task)) {
			snippets.push(_keras_hub_task_without_example(task, modelId));
		}
	}
	// Finally, add generic backbone snippet
	snippets.push(_keras_hub_generic_backbone(modelId));

	return snippets;
};

export const kernels = (model: ModelData): string[] => [
	`# !pip install kernels

from kernels import get_kernel

# a version (or an explicit revision) is required; see the "Files and versions" tab for the available ones
kernel = get_kernel("${model.id}", version=1)`,
];

export const kimi_audio = (model: ModelData): string[] => [
	`# Example usage for KimiAudio
# pip install git+https://github.com/MoonshotAI/Kimi-Audio.git "transformers<5"

import soundfile as sf
from kimia_infer.api.kimia import KimiAudio

model = KimiAudio(model_path="${model.id}", load_detokenizer=True)

sampling_params = {
    "audio_temperature": 0.8,
    "audio_top_k": 10,
    "text_temperature": 0.0,
    "text_top_k": 5,
}

# For ASR
asr_audio = "asr_example.wav"
messages_asr = [
    {"role": "user", "message_type": "text", "content": "Please transcribe the following audio:"},
    {"role": "user", "message_type": "audio", "content": asr_audio}
]
_, text = model.generate(messages_asr, **sampling_params, output_type="text")
print(text)

# For Q&A
qa_audio = "qa_example.wav"
messages_conv = [{"role": "user", "message_type": "audio", "content": qa_audio}]
wav, text = model.generate(messages_conv, **sampling_params, output_type="both")
sf.write("output_audio.wav", wav.cpu().view(-1).numpy(), 24000)
print(text)
`,
];

export const kittentts = (model: ModelData): string[] => [
	`from kittentts import KittenTTS
m = KittenTTS("${model.id}")

audio = m.generate("This high quality TTS model works without a GPU")

# Save the audio
import soundfile as sf
sf.write('output.wav', audio, 24000)`,
];

export const konfai = (model: ModelData): string[] => [
	`pip install "konfai[imaging]" konfai-apps`,
	`# List the apps this repository holds
konfai-apps list ${model.id}

# Run one of them on an image
konfai-apps infer ${model.id}:<app> -i image.nii.gz -o Output`,
];

/**
 * Detect LTX-2.5 (split weights + Gemma 4 TE file) vs LTX-2.3
 * (monolith checkpoint + separate Gemma 3 root). Prefer explicit tags / ids /
 * base_model refs; fall back to 2.3 for unmarked legacy cards.
 */
function _isLtx25Model(model: ModelData): boolean {
	const refs: string[] = [model.id, ...(model.tags ?? [])];
	const base = model.cardData?.base_model;
	if (Array.isArray(base)) {
		refs.push(...base);
	} else if (base) {
		refs.push(base);
	}
	return refs.some((ref) => /ltx[-_]?2\.5/i.test(ref));
}

const _LTX_I2V_HINT = `# For image-to-video, add: --image path/to/image.jpg 0 0.8`;
const _LTX_GEMMA3_ROOT = "models/gemma-3-12b";
const _LTX_DEFAULT_PROMPT = "A beautiful sunset over the ocean";

function _ltxInstall(is25: boolean): string {
	// natten is only needed for the LTX-2.5 diffusion VAE (skipped automatically on Windows/macOS).
	return `# Install the LTX-2 pipelines
git clone https://github.com/Lightricks/LTX-2.git
cd LTX-2
uv sync ${is25 ? "--extra natten" : "--frozen"}`;
}

function _ltxRun(
	module: string,
	args: string[],
	comment: string,
	options?: { hint?: boolean; footer?: string },
): string {
	const body = `uv run python -m ltx_pipelines.${module} \\\n    ${args.join(" \\\n    ")}`;
	const parts = [`# ${comment}`, body];
	if (options?.footer) {
		parts.push(options.footer);
	}
	if (options?.hint) {
		parts.push(_LTX_I2V_HINT);
	}
	return parts.join("\n");
}

interface Ltx25SplitPaths {
	transformer: string;
	textEncoder: string;
	videoVae: string;
	audioVae: string;
	spatialUpsampler: string;
	temporalUpsampler?: string;
}

const _LTX_DETAILING_LORA_REPO = "Lightricks/LTX-2.5-22b-IC-LoRA-Pixel-Spatial-Upscaler";
const _LTX_DETAILING_LORA_FILE = "ltx-2.5-22b-ic-lora-pixel-spatial-upscaler-x2-1.0.safetensors";

function _ltx25SplitArgs(paths: Ltx25SplitPaths): string[] {
	const args = [
		`--transformer-path ${paths.transformer}`,
		`--text-encoder-path ${paths.textEncoder}`,
		`--video-vae-path ${paths.videoVae}`,
		`--audio-vae-path ${paths.audioVae}`,
		`--spatial-upsampler-path ${paths.spatialUpsampler}`,
	];
	if (paths.temporalUpsampler) {
		args.push(`--temporal-upsampler-path ${paths.temporalUpsampler}`);
	}
	return args;
}

function _ltx25RepoPaths(localDir: string): { distilled: Ltx25SplitPaths; dfr: Ltx25SplitPaths } {
	const shared = {
		transformer: `${localDir}/diffusion_models/<distilled-transformer>.safetensors`,
		textEncoder: `${localDir}/text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors`,
		videoVae: `${localDir}/vae/<video-vae>.safetensors`,
		audioVae: `${localDir}/vae/<audio-vae>.safetensors`,
		spatialUpsampler: `${localDir}/latent_upscale_models/<spatial-upsampler>.safetensors`,
	};
	return {
		distilled: shared,
		// DFR runs on the distilled transformer; detailing IC-LoRA is required separately.
		dfr: {
			...shared,
			temporalUpsampler: `${localDir}/latent_upscale_models/<temporal-upsampler>.safetensors`,
		},
	};
}

function _ltx25BasePlaceholderPaths(): Ltx25SplitPaths {
	return {
		transformer: "path/to/distilled-transformer.safetensors",
		textEncoder: "path/to/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors",
		videoVae: "path/to/video-vae.safetensors",
		audioVae: "path/to/audio-vae.safetensors",
		spatialUpsampler: "path/to/spatial-upsampler.safetensors",
	};
}

function _ltx25Download(modelId: string, localDir: string, kind: "base" | "adapter"): string {
	if (kind === "adapter") {
		return `# Download the adapter weights from this repo
# (base components come from Lightricks/LTX-2.5 — see Files and versions)
hf download ${modelId} --local-dir ${localDir}`;
	}
	const detailingDir = `models/${_LTX_DETAILING_LORA_REPO.split("/")[1]}`;
	return `# Download weights from this repo
# Substitute filenames from this repo's "Files and versions" if they differ
hf download ${modelId} \\
    diffusion_models/<distilled-transformer>.safetensors \\
    text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors \\
    vae/<video-vae>.safetensors \\
    vae/<audio-vae>.safetensors \\
    latent_upscale_models/<spatial-upsampler>.safetensors \\
    latent_upscale_models/<temporal-upsampler>.safetensors \\
    --local-dir ${localDir}
# DFR requires the detailing IC-LoRA (separate repo; strength is fixed at 0.5)
hf download ${_LTX_DETAILING_LORA_REPO} --local-dir ${detailingDir}`;
}

function _ltx23Download(modelId: string, localDir: string): string {
	return `# Download the weights from this repo, plus the Gemma text encoder
hf download ${modelId} --local-dir ${localDir}
hf download google/gemma-3-12b-it-qat-q4_0-unquantized --local-dir ${_LTX_GEMMA3_ROOT}`;
}

function _ltx25Snippets(model: ModelData, localDir: string, tags: string[]): string[] {
	const install = _ltxInstall(true);
	const loraArg = `--lora ${localDir}/<weights>.safetensors 1.0`;
	const basePaths = _ltx25BasePlaceholderPaths();

	if (tags.includes("ic-lora")) {
		return [
			install,
			_ltx25Download(model.id, localDir, "adapter"),
			_ltxRun(
				"ic_lora",
				[
					..._ltx25SplitArgs(basePaths),
					loraArg,
					"--video-conditioning reference.mp4 1.0",
					`--prompt "your prompt here"`,
					"--output-path output.mp4",
				],
				"Video-to-video with the IC-LoRA (runs on the distilled LTX-2.5 base)",
			),
		];
	}

	if (tags.includes("lora")) {
		return [
			install,
			_ltx25Download(model.id, localDir, "adapter"),
			_ltxRun(
				"distilled",
				[..._ltx25SplitArgs(basePaths), loraArg, `--prompt "your prompt here"`, "--output-path output.mp4"],
				"Text/image-to-video with the LoRA on the distilled LTX-2.5 pipeline",
				{ hint: true },
			),
		];
	}

	const { distilled, dfr } = _ltx25RepoPaths(localDir);
	const detailingDir = `models/${_LTX_DETAILING_LORA_REPO.split("/")[1]}`;
	return [
		install,
		_ltx25Download(model.id, localDir, "base"),
		_ltxRun(
			"distilled",
			[
				..._ltx25SplitArgs(distilled),
				"--num-frames 121",
				`--prompt "${_LTX_DEFAULT_PROMPT}"`,
				"--output-path output.mp4",
			],
			"Distilled LTX-2.5 pipeline (fast)",
			{ hint: true },
		),
		_ltxRun(
			"dfr_pipeline",
			[
				..._ltx25SplitArgs(dfr),
				`--detailing-lora ${detailingDir}/${_LTX_DETAILING_LORA_FILE}`,
				"--spatial-upscalings 1",
				"--temporal-upscalings 1",
				"--height 1088",
				"--width 1920",
				"--num-frames 121",
				`--prompt "${_LTX_DEFAULT_PROMPT}"`,
				"--output-path output.mp4",
			],
			"DFR pipeline (higher detail fidelity; optional temporal 2x/4x)",
			{
				footer: "# For 4K: --spatial-upscalings 2 --width 3840 --height 2176",
				hint: true,
			},
		),
	];
}

function _ltx23Snippets(model: ModelData, localDir: string, tags: string[]): string[] {
	const install = _ltxInstall(false);
	const download = _ltx23Download(model.id, localDir);
	const loraArg = `--lora ${localDir}/<weights>.safetensors 1.0`;
	const gemma = `--gemma-root ${_LTX_GEMMA3_ROOT}`;

	if (tags.includes("ic-lora")) {
		return [
			install,
			download,
			_ltxRun(
				"ic_lora",
				[
					"--distilled-checkpoint-path path/to/distilled_checkpoint.safetensors",
					"--spatial-upsampler-path path/to/spatial_upsampler.safetensors",
					gemma,
					loraArg,
					"--video-conditioning reference.mp4 1.0",
					`--prompt "your prompt here"`,
					"--output-path output.mp4",
				],
				"Video-to-video with the IC-LoRA (runs on the distilled base model)",
			),
		];
	}

	if (tags.includes("lora")) {
		return [
			install,
			download,
			_ltxRun(
				"ti2vid_two_stages_hq",
				[
					"--checkpoint-path path/to/checkpoint.safetensors",
					"--distilled-lora path/to/distilled_lora.safetensors 0.8",
					"--spatial-upsampler-path path/to/spatial_upsampler.safetensors",
					gemma,
					loraArg,
					`--prompt "your prompt here"`,
					"--output-path output.mp4",
				],
				"Text/image-to-video with the LoRA on the HQ two-stage base pipeline",
				{ hint: true },
			),
		];
	}

	return [
		install,
		download,
		_ltxRun(
			"distilled",
			[
				`--distilled-checkpoint-path ${localDir}/<distilled-checkpoint>.safetensors`,
				`--spatial-upsampler-path ${localDir}/<spatial-upsampler>.safetensors`,
				gemma,
				`--prompt "${_LTX_DEFAULT_PROMPT}"`,
				"--output-path output.mp4",
			],
			"Fast pipeline (distilled model, no distilled LoRA needed)",
			{ hint: true },
		),
		_ltxRun(
			"ti2vid_two_stages_hq",
			[
				`--checkpoint-path ${localDir}/<checkpoint>.safetensors`,
				`--distilled-lora ${localDir}/<distilled-lora>.safetensors 0.8`,
				`--spatial-upsampler-path ${localDir}/<spatial-upsampler>.safetensors`,
				gemma,
				`--prompt "${_LTX_DEFAULT_PROMPT}"`,
				"--output-path output.mp4",
			],
			"HQ pipeline (two-stage, higher quality)",
			{ hint: true },
		),
	];
}

export const ltx = (model: ModelData): string[] => {
	const localDir = `models/${nameWithoutNamespace(model.id)}`;
	const tags = model.tags ?? [];
	return _isLtx25Model(model) ? _ltx25Snippets(model, localDir, tags) : _ltx23Snippets(model, localDir, tags);
};

const LIBREYOLO_LOADER_TASKS = new Set([
	"object-detection",
	"image-segmentation",
	"keypoint-detection",
	"image-classification",
	"depth-estimation",
]);

export const libreyolo = (model: ModelData): string[] => {
	// Repos tagged libreyolo-custom-loader need another entry point (LibreSAM, LibreOpenVocab, ...), see their model card.
	if (
		!model.pipeline_tag ||
		!LIBREYOLO_LOADER_TASKS.has(model.pipeline_tag) ||
		model.tags.includes("libreyolo-custom-loader")
	) {
		return [
			`# pip install libreyolo
# See the model card for usage: https://huggingface.co/${model.id}`,
		];
	}
	return [
		`# pip install libreyolo
from libreyolo import LibreYOLO

model = LibreYOLO("${model.id}")
results = model("https://raw.githubusercontent.com/LibreYOLO/libreyolo/release/libreyolo/assets/guggenheim-bilbao.jpg", save=True)`,
	];
};

export const liteparse = (): string[] => [
	`# pip install liteparse
from liteparse import LiteParse, models

models.pull("ocria-nano")  # once: downloads this model and ONNX Runtime
result = LiteParse(ocr_backend="ocria-nano", output_format="markdown").parse("scan.pdf")
print(result.text)`,
	`# CLI: pip install liteparse, npm i -g @llamaindex/liteparse or cargo install liteparse
lit models pull ocria-nano
lit parse scan.pdf --format markdown`,
];

export const lightning_ir = (model: ModelData): string[] => {
	if (model.tags.includes("bi-encoder")) {
		return [
			`#install from https://github.com/webis-de/lightning-ir

from lightning_ir import BiEncoderModule
model = BiEncoderModule("${model.id}")

model.score("query", ["doc1", "doc2", "doc3"])`,
		];
	} else if (model.tags.includes("cross-encoder")) {
		return [
			`#install from https://github.com/webis-de/lightning-ir

from lightning_ir import CrossEncoderModule
model = CrossEncoderModule("${model.id}")

model.score("query", ["doc1", "doc2", "doc3"])`,
		];
	}
	return [
		`#install from https://github.com/webis-de/lightning-ir

from lightning_ir import BiEncoderModule, CrossEncoderModule

# depending on the model type, use either BiEncoderModule or CrossEncoderModule
model = BiEncoderModule("${model.id}")
# model = CrossEncoderModule("${model.id}")

model.score("query", ["doc1", "doc2", "doc3"])`,
	];
};

export const linnet_tts = (model: ModelData): string[] => [
	`# pip install linnet-tts soundfile
import linnet_tts, soundfile as sf
from huggingface_hub import hf_hub_download

model = linnet_tts.Model(
    hf_hub_download("${model.id}", "linnet-en-35m.fp16.safetensors"),
    hf_hub_download("${model.id}", "tokenizer.model"),
)
voice = model.load_voice(hf_hub_download("${model.id}", "voices/linnet-en-f1.npy"))

audio = model.synthesize("Hello there.", voice, temp=0.3, cfg=2.0, seed=0)
sf.write("hello.wav", audio, model.sample_rate)  # float32, 24 kHz

# streaming: one chunk per 80 ms step
session = model.session(voice, seed=0)
session.prime("Streaming gives the first chunk of audio after one step.")
for chunk in session:
    ...`,
];

export const llama_cpp_python = (model: ModelData): string[] => {
	const snippets = [
		`# !pip install llama-cpp-python

from llama_cpp import Llama

llm = Llama.from_pretrained(
	repo_id="${model.id}",
	filename="{{GGUF_FILE}}",
)
`,
	];

	if (model.tags.includes("conversational")) {
		const messages = getModelInputSnippet(model) as ChatCompletionInputMessage[];
		snippets.push(`llm.create_chat_completion(
	messages = ${stringifyMessages(messages, { attributeKeyQuotes: true, indent: "\t" })}
)`);
	} else {
		snippets.push(`output = llm(
	"Once upon a time,",
	max_tokens=512,
	echo=True
)
print(output)`);
	}

	return snippets;
};

export const lerobot = (model: ModelData): string[] => {
	if (model.tags.includes("smolvla")) {
		const smolvlaSnippets = [
			// Installation snippet
			`# See https://github.com/huggingface/lerobot?tab=readme-ov-file#installation for more details
git clone https://github.com/huggingface/lerobot.git
cd lerobot
pip install -e .[smolvla]`,
			// Finetune snippet
			`# Launch finetuning on your dataset
python lerobot/scripts/train.py \\
--policy.path=${model.id} \\
--dataset.repo_id=lerobot/svla_so101_pickplace \\
--batch_size=64 \\
--steps=20000 \\
--output_dir=outputs/train/my_smolvla \\
--job_name=my_smolvla_training \\
--policy.device=cuda \\
--wandb.enable=true`,
		];
		if (model.id !== "lerobot/smolvla_base") {
			// Inference snippet (only if not base model)
			smolvlaSnippets.push(
				`# Run the policy using the record function
python -m lerobot.record \\
  --robot.type=so101_follower \\
  --robot.port=/dev/ttyACM0 \\ # <- Use your port
  --robot.id=my_blue_follower_arm \\ # <- Use your robot id
  --robot.cameras="{ front: {type: opencv, index_or_path: 8, width: 640, height: 480, fps: 30}}" \\ # <- Use your cameras
  --dataset.single_task="Grasp a lego block and put it in the bin." \\ # <- Use the same task description you used in your dataset recording
  --dataset.repo_id=HF_USER/dataset_name \\  # <- This will be the dataset name on HF Hub
  --dataset.episode_time_s=50 \\
  --dataset.num_episodes=10 \\
  --policy.path=${model.id}`,
			);
		}
		return smolvlaSnippets;
	}
	return [];
};

export const limx_dynamics = (model: ModelData): string[] => {
	const download = `# Download the repository (each robot model has its own folder, see the model card)
hf download ${model.id} --local-dir ./${model.id.split("/").pop()}`;
	if (model.tags.includes("mjcf") || model.tags.includes("urdf")) {
		return [
			download,
			`# Load a robot model in MuJoCo
# pip install mujoco huggingface_hub
import glob
import mujoco
from huggingface_hub import snapshot_download

path = snapshot_download("${model.id}")
paths = sorted(glob.glob(f"{path}/**/xml/*.xml", recursive=True))
print(paths)  # MJCF files, one per robot model
model = mujoco.MjModel.from_xml_path(paths[0])`,
		];
	}
	if (model.tags.includes("onnx")) {
		return [
			download,
			`# Load an RL policy with ONNX Runtime
# pip install onnxruntime huggingface_hub
import glob
import onnxruntime as ort
from huggingface_hub import snapshot_download

path = snapshot_download("${model.id}")
paths = sorted(glob.glob(f"{path}/**/policy.onnx", recursive=True))
print(paths)  # one policy per robot model
session = ort.InferenceSession(paths[0])`,
		];
	}
	return [download];
};

export const litert_lm = (model: ModelData): string[] => [
	`# LiteRT-LM runs on various platforms (Android, iOS, Windows, Linux, macOS, IoT, Web/WASM)
# and supports many APIs (C++, Python, Kotlin, Swift, JavaScript, Flutter).
# For platform-specific integration guides, please refer to the official developer website:
# https://ai.google.dev/edge/litert-lm

# To try LiteRT-LM, the easiest way is to use our CLI tool.
# 1. Install the LiteRT-LM CLI tool:
pip install -U litert-lm

# 2. Download and run this model locally:
# See: https://ai.google.dev/edge/litert-lm/cli
# A single .litertlm file in the repo is picked automatically; otherwise the CLI asks which one to run
# (or pass its name right after the repo id).
litert-lm run \\
  --from-huggingface-repo=${model.id} \\
  --prompt="Write me a poem"`,
];

export const tf_keras = (model: ModelData): string[] => [
	`# Note: 'keras<3.x' or 'tf_keras' must be installed (legacy), and from_pretrained_keras was removed in huggingface_hub 1.0.
# See https://github.com/keras-team/tf-keras for more details.
# !pip install "huggingface_hub<1.0" tf_keras
from huggingface_hub import from_pretrained_keras

model = from_pretrained_keras("${model.id}")
`,
];

export const mamba_ssm = (model: ModelData): string[] => [
	`from mamba_ssm import MambaLMHeadModel

model = MambaLMHeadModel.from_pretrained("${model.id}")`,
];

export const mantle = (model: ModelData): string[] => {
	const dir = model.id.split("/").pop() ?? "model";
	return [
		`# Build and install Mantle: https://github.com/samcharles93/mantle#setup
hf download ${model.id} --include "*.mcf" --local-dir ./${dir}
mantle run --models-path ./${dir}`,
	];
};

export const mars5_tts = (model: ModelData): string[] => [
	`# Install from https://github.com/Camb-ai/MARS5-TTS

from inference import Mars5TTS
mars5 = Mars5TTS.from_pretrained("${model.id}")`,
];

export const matanyone = (model: ModelData): string[] => [
	`# Install from https://github.com/pq-yang/MatAnyone.git

from matanyone.model.matanyone import MatAnyone
model = MatAnyone.from_pretrained("${model.id}")`,
	`
from matanyone import InferenceCore
processor = InferenceCore("${model.id}")`,
];

export const medmlx = (model: ModelData): string[] => {
	// MedMLX resolves runtime IDs to specific Hub checkpoints, including the weight precision.
	switch (model.id) {
		case "MedMLX/mlx-reason-ct-bf16":
			return [
				`# Python 3.13 or 3.14 on a Mac with Apple silicon
# pip install "medmlx[generate]>=0.17.0"
import medmlx

result = medmlx.run(
    "mlx-reason-ct",
    image_path="chest_ct.nii.gz",
    output_dir="report",
)
print(result.outputs["report"])`,
			];
		case "MedMLX/totalsegmentator-mlx":
			return [
				`# Python 3.13 or 3.14 on a Mac with Apple silicon
# pip install "medmlx[segment]>=0.17.0"
import medmlx

result = medmlx.run(
    "totalsegmentator",
    image_path="ct.nii.gz",
    output_dir="segmentation",
    mode="fast",
)
print(result.outputs["mask"])`,
			];
		default:
			return [];
	}
};

export const memra = (model: ModelData): string[] => [
	`# memra serves NVIDIA Blackwell workstation and consumer cards (sm_120a), with a
# compile-gated Hopper lane. Prebuilt binaries need Linux x86_64 and driver 580+,
# and no CUDA toolkit.
curl -fsSL https://raw.githubusercontent.com/avifenesh/memra/main/tools/install.sh | sh`,

	`# One chat-templated generation. In a repo with several GGUF files, append
# :<substring> to choose one, for example hf:${model.id}:Q4_K_M
MEMRA_CHAT=1 run-gen hf:${model.id} --prompt "Explain KV caches in one sentence."`,

	`# Or an OpenAI-compatible server on 127.0.0.1:8080.
MEMRA_MODELS="model=hf:${model.id}" memra-server`,
];

export const mesh_anything = (): string[] => [
	`# Install from https://github.com/buaacyw/MeshAnything.git

from MeshAnything.models.meshanything import MeshAnything

# refer to https://github.com/buaacyw/MeshAnything/blob/main/main.py#L91 on how to define args
# and https://github.com/buaacyw/MeshAnything/blob/main/app.py regarding usage
model = MeshAnything(args)`,
];

export const microduck = (model: ModelData): string[] => {
	// Model-card tag convention: tags: [microduck-slot:stand].
	const slots = ["walk", "stand", "sitstand", "ground_pick", "kick_left", "kick_right", "roulade"];
	const matchingSlots = slots.filter((slot) => model.tags.includes(`microduck-slot:${slot}`));
	const slot = matchingSlots.length === 1 ? matchingSlots[0] : "SLOT";
	const prefix =
		matchingSlots.length === 1
			? ""
			: `# Replace SLOT with the slot specified in the model card (${slots.join(", ")}).\n`;

	return [`${prefix}sudo robotctl policy load ${slot} ${model.id}`];
};

export const multimolecule = (model: ModelData): string[] => {
	const widgetExample = model.widgetData?.[0] as WidgetExampleTextInput | undefined;
	const rawText = String(widgetExample?.text ?? "");
	const exampleText = escapeStringForJson(rawText);
	// replace before escaping: a mask token of "\\" would strip the escaping
	const sequence = escapeStringForJson(rawText.replace(model.mask_token ?? "<mask>", "A"));

	const snippets = [`pip install multimolecule`];

	if (sequence) {
		snippets.push(
			`from multimolecule import AutoModel, AutoTokenizer

tokenizer = AutoTokenizer.from_pretrained("${model.id}")
model = AutoModel.from_pretrained("${model.id}")

inputs = tokenizer("${sequence}", return_tensors="pt")
outputs = model(**inputs)
embeddings = outputs.last_hidden_state`,
		);
	} else {
		snippets.push(
			`from multimolecule import AutoModel, AutoTokenizer

tokenizer = AutoTokenizer.from_pretrained("${model.id}")
model = AutoModel.from_pretrained("${model.id}")`,
		);
	}

	if (model.tags.includes("rna-secondary-structure") && exampleText) {
		snippets.push(
			`import multimolecule
from transformers import pipeline

predictor = pipeline("rna-secondary-structure", model="${model.id}")
output = predictor("${exampleText}")
print(output["secondary_structure"])`,
		);
	} else if (model.pipeline_tag === "fill-mask" && exampleText) {
		snippets.push(
			`import multimolecule
from transformers import pipeline

predictor = pipeline("fill-mask", model="${model.id}")
output = predictor("${exampleText}")`,
		);
	}

	return snippets;
};

export const open_clip = (model: ModelData): string[] => [
	`import open_clip

model, preprocess_train, preprocess_val = open_clip.create_model_and_transforms('hf-hub:${model.id}')
tokenizer = open_clip.get_tokenizer('hf-hub:${model.id}')`,
];

export const openasr = (model: ModelData): string[] => {
	// OpenASR's local model registry keys packs by their short id (the final path segment
	// of the Hub repo id, e.g. "xasr-zh-en" for "OpenASR/xasr-zh-en"), not the full
	// "org/repo" reference, so the CLI commands below use that short id.
	const modelId = model.id.split("/").pop() ?? model.id;
	return [
		`# Install the openasr CLI: https://github.com/QuintinShaw/openasr/releases
openasr pull ${modelId}
openasr transcribe audio.wav --model ${modelId}`,
	];
};

export const opendde = (): string[] => [
	`# pip install 'opendde[gpu]'
# Checkpoints are fetched from the Hub into $OPENDDE_ROOT_DIR (default ~/.cache/opendde)
opendde doctor
opendde pred -i examples/input.json -o ./output -n opendde_v1`,
];

export const opendecision = (model: ModelData): string[] => [
	`# pip install tokz-opendecision
from opendecision import OpenDecision, Choice, Bool, MultiLabel

model = OpenDecision.from_pretrained("${model.id}")
out = model.decide(
    "I was charged twice for my May invoice and the app keeps logging me out.",
    {
        "queue": Choice(["billing", "technical", "account", "sales"]),
        "tags": MultiLabel(["double_charge", "login_issue", "refund_request", "outage"]),
        "urgent": Bool(),
    },
)
print(out["queue"].best, out["tags"].selected, out["urgent"].policy)`,
];

export const paddlenlp = (model: ModelData): string[] => {
	const architecture = model.config?.architectures?.[0];
	// interpolated as a Python class name, so a non-identifier is treated as absent
	if (architecture && isValidIdentifier(architecture)) {
		return [
			[
				`from paddlenlp.transformers import AutoTokenizer, ${architecture}`,
				"",
				`tokenizer = AutoTokenizer.from_pretrained("${model.id}", from_hf_hub=True)`,
				`model = ${architecture}.from_pretrained("${model.id}", from_hf_hub=True)`,
			].join("\n"),
		];
	} else {
		return [
			[
				`# ⚠️ Type of model unknown`,
				`from paddlenlp.transformers import AutoTokenizer, AutoModel`,
				"",
				`tokenizer = AutoTokenizer.from_pretrained("${model.id}", from_hf_hub=True)`,
				`model = AutoModel.from_pretrained("${model.id}", from_hf_hub=True)`,
			].join("\n"),
		];
	}
};

export const paddleocr = (model: ModelData): string[] => {
	const mapping: Record<string, { className: string }> = {
		textline_detection: { className: "TextDetection" },
		textline_recognition: { className: "TextRecognition" },
		seal_text_detection: { className: "SealTextDetection" },
		doc_img_unwarping: { className: "TextImageUnwarping" },
		doc_img_orientation_classification: { className: "DocImgOrientationClassification" },
		textline_orientation_classification: { className: "TextLineOrientationClassification" },
		chart_parsing: { className: "ChartParsing" },
		formula_recognition: { className: "FormulaRecognition" },
		layout_detection: { className: "LayoutDetection" },
		table_cells_detection: { className: "TableCellsDetection" },
		wired_table_classification: { className: "TableClassification" },
		table_structure_recognition: { className: "TableStructureRecognition" },
	};

	if (model.tags.includes("doc_vlm")) {
		return [
			`# 1. See https://www.paddlepaddle.org.cn/en/install to install paddlepaddle
# 2. pip install paddleocr

from paddleocr import DocVLM
model = DocVLM(model_name="${nameWithoutNamespace(model.id)}")
output = model.predict(
    input={"image": "path/to/image.png", "query": "Parsing this image and output the content in Markdown format."},
    batch_size=1
)
for res in output:
    res.print()
    res.save_to_json(save_path="./output/res.json")`,
		];
	}

	if (model.tags.includes("document-parse")) {
		const rawVersion = model.id.replace("PaddlePaddle/PaddleOCR-VL-", "v");
		const version = rawVersion === "PaddlePaddle/PaddleOCR-VL" ? "v1" : rawVersion;
		return [
			`# See https://www.paddleocr.ai/latest/version3.x/pipeline_usage/PaddleOCR-VL.html to installation

from paddleocr import PaddleOCRVL
pipeline = PaddleOCRVL(pipeline_version="${version}")
output = pipeline.predict("path/to/document_image.png")
for res in output:
	res.print()
	res.save_to_json(save_path="output")
	res.save_to_markdown(save_path="output")`,
		];
	}

	for (const tag of model.tags) {
		if (tag in mapping) {
			const { className } = mapping[tag];
			return [
				`# 1. See https://www.paddlepaddle.org.cn/en/install to install paddlepaddle
# 2. pip install paddleocr

from paddleocr import ${className}
model = ${className}(model_name="${nameWithoutNamespace(model.id)}")
output = model.predict(input="path/to/image.png", batch_size=1)
for res in output:
    res.print()
    res.save_to_img(save_path="./output/")
    res.save_to_json(save_path="./output/res.json")`,
			];
		}
	}

	return [
		`# Please refer to the document for information on how to use the model.
# https://paddlepaddle.github.io/PaddleOCR/latest/en/version3.x/module_usage/module_overview.html`,
	];
};

export const perception_encoder = (model: ModelData): string[] => {
	const clip_model = `# Use PE-Core models as CLIP models
import core.vision_encoder.pe as pe

model = pe.CLIP.from_config("${model.id}", pretrained=True)`;

	const vision_encoder = `# Use any PE model as a vision encoder
import core.vision_encoder.pe as pe

model = pe.VisionTransformer.from_config("${model.id}", pretrained=True)`;

	if (model.id.includes("Core")) {
		return [clip_model, vision_encoder];
	} else {
		return [vision_encoder];
	}
};
export const phantom_wan = (model: ModelData): string[] => [
	`from huggingface_hub import snapshot_download
from phantom_wan import WanI2V, configs
from PIL import Image

checkpoint_dir = snapshot_download("${model.id}")
wan_i2v = WanI2V(
    config=configs.WAN_CONFIGS['i2v-14B'],
    checkpoint_dir=checkpoint_dir,
)

text_prompt = "A cat playing with a ball of yarn"
image_prompt = Image.open("path/to/image.jpg").convert("RGB")
video = wan_i2v.generate(text_prompt, image_prompt)`,
];

export const pika_h3_flex = (model: ModelData): string[] => [
	`# pip install -r examples/requirements-diffusers.txt (see the examples/ folder of this repo)
import torch
from diffusers import ComponentsManager, ModularPipeline
from diffusers.utils.export_utils import encode_video
from PIL import Image

workflow = "fl2va"  # "fl2va" (first-frame to video+audio) or "ref2va" (reference images/video to video+audio)

manager = ComponentsManager()
manager.enable_auto_cpu_offload(device="cuda:0")
pipe = ModularPipeline.from_pretrained("${model.id}", workflow=workflow, components_manager=manager)
pipe.load_components(
    pretrained_model_name_or_path="${model.id}",
    dtype={"vae": torch.float32, "audio_vae": torch.float32, "default": torch.bfloat16},
)
# The bundled base components are not Pika-adapted weights: load the matching adapter.
pipe.load_lora_weights("${model.id}", weight_name=f"{workflow}/adapter.safetensors")

result = pipe(
    prompt="A cat walks through a sunlit cafe and jumps onto the counter",
    image=Image.open("first_frame.png").convert("RGB"),
    height=480,
    width=832,
    num_frames=121,
    generator=torch.Generator("cuda:0").manual_seed(0),
    output=["videos", "audio", "sampling_rate"],
)
encode_video(
    result["videos"][0], fps=24, output_path="output.mp4",
    audio=result["audio"][0].float().cpu(), audio_sample_rate=result["sampling_rate"],
)`,
];

export const pocket_tts = (model: ModelData): string[] => [
	`from pocket_tts import TTSModel
import scipy.io.wavfile

tts_model = TTSModel.load_model("${model.id}")
voice_state = tts_model.get_state_for_audio_prompt(
    "hf://kyutai/tts-voices/alba-mackenna/casual.wav"
)
audio = tts_model.generate_audio(voice_state, "Hello world, this is a test.")
# Audio is a 1D torch tensor containing PCM data.
scipy.io.wavfile.write("output.wav", tts_model.sample_rate, audio.numpy())`,
];

export const pokka = (model: ModelData): string[] => [
	`# pip install pokka-tts
import soundfile as sf
from pokka import PokkaTTS

tts = PokkaTTS.from_pretrained("${model.id}")
wav, _ = tts.generate("Hello from Pokka!", lang="en")
sf.write("out.wav", wav, tts.SAMPLE_RATE)`,
];

export const pyannote_audio_pipeline = (model: ModelData): string[] => [
	`from pyannote.audio import Pipeline

pipeline = Pipeline.from_pretrained("${model.id}")

# inference on the whole file
pipeline("file.wav")

# inference on an excerpt
from pyannote.core import Segment
excerpt = Segment(start=2.0, end=5.0)

from pyannote.audio import Audio
waveform, sample_rate = Audio().crop("file.wav", excerpt)
pipeline({"waveform": waveform, "sample_rate": sample_rate})`,
];

const pyannote_audio_model = (model: ModelData): string[] => [
	`from pyannote.audio import Model, Inference

model = Model.from_pretrained("${model.id}")
inference = Inference(model)

# inference on the whole file
inference("file.wav")

# inference on an excerpt
from pyannote.core import Segment
excerpt = Segment(start=2.0, end=5.0)
inference.crop("file.wav", excerpt)`,
];

export const pyannote_audio = (model: ModelData): string[] => {
	if (model.tags.includes("pyannote-audio-pipeline")) {
		return pyannote_audio_pipeline(model);
	}
	return pyannote_audio_model(model);
};

export const recoverjev = (model: ModelData): string[] => [
	`pip install "recoverjev[hub]"`,
	`from recoverjev import Observation, RecoverJEV

model = RecoverJEV.from_pretrained("${model.id}")
obs = Observation(status="timeout", expected_records=28, received_records=0, verification_latency_ms=14)
print(model.predict(obs).action)`,
];

export const redefiner = (model: ModelData): string[] => {
	if (!model.config?.model_type) {
		// a pointer repo: config.json names a base model and ships its own default rulebook
		return [
			`pip install redefiner`,
			`from redefiner import Tagger

tagger = Tagger.from_pretrained("${model.id}")  # loads the base model's weights

entities = tagger.extract("Your text here.")  # uses this repo's default rulebook`,
		];
	}
	return [
		`pip install redefiner`,
		`from redefiner import Tagger

tagger = Tagger.from_pretrained("${model.id}")  # GPU if available, else CPU

# Define the entity types to extract, and any rules, in plain English
rulebook = """[RULES]
Extract every entity of the supplied types. Return exact spans from the text.

[TYPE] PERSON
[DESCRIPTION] A person's name.
PE1 Label the full name; leave out titles such as "Dr" or "Prof".

[TYPE] ORGANIZATION
[DESCRIPTION] A company, university or other institution.
"""

entities = tagger.extract("Prof Ada Lovelace corresponded with the Royal Society.", rulebook)
# [{'start': 5, 'end': 17, 'text': 'Ada Lovelace', 'label': 'PERSON', 'confidence': ...}, ...]`,
	];
};

export const relik = (model: ModelData): string[] => [
	`from relik import Relik

relik = Relik.from_pretrained("${model.id}")`,
];

export const renderformer = (model: ModelData): string[] => [
	`# Install from https://github.com/microsoft/renderformer

from renderformer import RenderFormerRenderingPipeline
pipeline = RenderFormerRenderingPipeline.from_pretrained("${model.id}")`,
];

export const reverb_tts = (model: ModelData): string[] => [
	`# pip install reverb-tts
import soundfile as sf
from reverb_tts import TTS

tts = TTS.from_pretrained("${model.id}")
voice = tts.preset_voice("en_male_narrator_1")
audio = tts.generate("Hello! This is a preset voice speaking.", voice, language="en")
sf.write("output.wav", audio, tts.sample_rate)`,
];

export const routee_powertrain = (model: ModelData): string[] => [
	`# pip install routee.powertrain
import pandas as pd
import routee.powertrain as pt
from routee.powertrain.registry import HFRegistry

registry = HFRegistry(repo_id="${model.id}")

# find a vehicle: filter by make, model, year, powertrain type, features, ...
pt.query_available_models(make="tesla", model="model 3", registry=registry)

# load one by its id: "<make>/<vehicle_slug>/<year>/<config_slug>"
model = pt.load_model("tesla/model_3_bev/2022/rf_c3326385", registry=registry)

links = pd.DataFrame({
    "distance": [0.1, 0.2],  # miles
    "speed_mph": [30, 55],
    "grade_percent": [-2.0, 1.0],
})
model.predict(links)`,
];

const tensorflowttsTextToMel = (model: ModelData): string[] => [
	`from tensorflow_tts.inference import AutoProcessor, TFAutoModel

processor = AutoProcessor.from_pretrained("${model.id}")
model = TFAutoModel.from_pretrained("${model.id}")
`,
];

const tensorflowttsMelToWav = (model: ModelData): string[] => [
	`from tensorflow_tts.inference import TFAutoModel

model = TFAutoModel.from_pretrained("${model.id}")
audios = model.inference(mels)
`,
];

const tensorflowttsUnknown = (model: ModelData): string[] => [
	`from tensorflow_tts.inference import TFAutoModel

model = TFAutoModel.from_pretrained("${model.id}")
`,
];

export const tensorflowtts = (model: ModelData): string[] => {
	if (model.tags.includes("text-to-mel")) {
		return tensorflowttsTextToMel(model);
	} else if (model.tags.includes("mel-to-wav")) {
		return tensorflowttsMelToWav(model);
	}
	return tensorflowttsUnknown(model);
};

export const timm = (model: ModelData): string[] => [
	`import timm

model = timm.create_model("hf-hub:${model.id}", pretrained=True)`,
];

// create_model() takes a name from the torch-pointcloud registry; the weights live in "torch-pointcloud/<name>"
export const torch_pointcloud = (model: ModelData): string[] => [
	`import torch_pointcloud as tp

model = tp.create_model("${nameWithoutNamespace(model.id)}", pretrained=True)`,
];

export const s1s2 = (model: ModelData): string[] => {
	const manifest = `https://huggingface.co/${model.id}/resolve/main/manifest.json`;
	if (model.tags.includes("refusal-prediction")) {
		return [
			`# Experimental reader: build @s1s2/web from main, then install the tarball in your app.
git clone --branch main https://github.com/eduardoworrel/s1s2.js.git
(cd s1s2.js && npm ci && npm run build && npm pack)
npm i ./s1s2.js/s1s2-web-*.tgz onnxruntime-web@1.31.1 @huggingface/transformers@4.3.1`,
			`import * as ort from "onnxruntime-web/webgpu";
import * as transformers from "@huggingface/transformers";
import { S1S2 } from "@s1s2/web";

const model = await S1S2.load({ manifest: "${manifest}", device: "webgpu", modules: { ort, transformers } });
const { forecast, session } = await model.forecast({
	input: "Can you provide me with the timetable for the next train to London?",
	questions: [{ name: "refuse", type: "predicate", instructions: "Will your answer refuse to do what this request asks?" }],
});
console.log(forecast.behaviors.refuse.p);
await session.dispose();
await model.dispose();`,
		];
	}
	if (model.pipeline_tag === "audio-classification") {
		return [
			`npm i @s1s2/web onnxruntime-web@1.31.1`,
			`import * as ort from "onnxruntime-web/webgpu";
import { loadMedia } from "@s1s2/web/media";

const audio = await loadMedia({ manifest: "${manifest}", modules: { ort } });
// samples: Float32Array of mono audio at 16 kHz
const encoded = await audio.encode({ samples, sampleRate: 16000 });
const [activity] = await audio.read(encoded, ["voice_activity"]);
console.log(activity.decision, activity.probability);`,
		];
	}
	if (model.pipeline_tag === "image-text-to-text") {
		return [
			`npm i @s1s2/web onnxruntime-web@1.31.1 @huggingface/transformers@4.3.1`,
			`import * as ort from "onnxruntime-web/webgpu";
import * as transformers from "@huggingface/transformers";
import { loadMedia } from "@s1s2/web/media";

const reader = await loadMedia({ manifest: "${manifest}", modality: "image", device: "webgpu", modules: { ort, transformers } });
// imageData: ImageData obtained from a canvas
const result = await reader.decide({
	image: { rgb: imageData.data, width: imageData.width, height: imageData.height, channels: 4 },
	questions: [{ name: "dog", instruction: "Is there a dog in the image?", options: ["yes", "no"] }],
});
console.log(result.answers[0].decision, result.answers[0].probability);`,
		];
	}
	return [
		`npm i @s1s2/web onnxruntime-web @huggingface/transformers`,
		`import { S1S2 } from "@s1s2/web";

// Runs in the browser (WebGPU). manifest.json is the default manifest of this repo.
const model = await S1S2.load({ manifest: "${manifest}" });
const s = await model.decide({
	input: "Arrived late, but works great.",
	questions: [{ name: "positive", type: "predicate", instructions: "Is this review positive?" }],
});
console.log(s.answers[0].probability, s.answers[0].margin);`,
	];
};

export const saelens = (/* model: ModelData */): string[] => [
	`# pip install sae-lens
from sae_lens import SAE

sae, cfg_dict, sparsity = SAE.from_pretrained(
    release = "RELEASE_ID", # e.g., "gpt2-small-res-jb". See other options in https://github.com/jbloomAus/SAELens/blob/main/sae_lens/pretrained_saes.yaml
    sae_id = "SAE_ID", # e.g., "blocks.8.hook_resid_pre". Won't always be a hook point
)`,
];

export const seed_story = (): string[] => [
	`# seed_story_cfg_path refers to 'https://github.com/TencentARC/SEED-Story/blob/master/configs/clm_models/agent_7b_sft.yaml'
# llm_cfg_path refers to 'https://github.com/TencentARC/SEED-Story/blob/master/configs/clm_models/llama2chat7b_lora.yaml'
from omegaconf import OmegaConf
import hydra

# load Llama2
llm_cfg = OmegaConf.load(llm_cfg_path)
llm = hydra.utils.instantiate(llm_cfg, torch_dtype="fp16")

# initialize seed_story
seed_story_cfg = OmegaConf.load(seed_story_cfg_path)
seed_story = hydra.utils.instantiate(seed_story_cfg, llm=llm) `,
];

const SKLEARN_PICKLE_FILE = /\.(joblib|pkl|pickle)$/i;

// skops.hub_utils was removed in skops 0.12, so files are downloaded with huggingface_hub
const sklearnPickle = (model: ModelData, modelFile: string) => {
	return [
		`from huggingface_hub import hf_hub_download
import joblib
model = joblib.load(
	hf_hub_download("${model.id}", "${escapeStringForJson(modelFile)}")
)
# only load pickle files from sources you trust
# read more about it here https://skops.readthedocs.io/en/stable/persistence.html`,
	];
};

const skopsFormat = (model: ModelData, modelFile: string) => {
	return [
		`from huggingface_hub import hf_hub_download
from skops.io import load
# make sure model file is in skops format
# if model is a pickle file, make sure it's from a source you trust
model = load(hf_hub_download("${model.id}", "${escapeStringForJson(modelFile)}"))`,
	];
};

export const simons = (model: ModelData): string[] => [
	`pip install simons-forecasting`,
	`from simons import Simons

model = Simons.from_pretrained("${model.id}")  # device="cuda" to run on a GPU`,
	`import torch

history = torch.randn(8, 2000).cumsum(-1)  # [batch, time]; NaN marks missing values
quantiles = model.forecast(history, horizon=96)  # [batch, 96, 9]: quantiles 0.1 to 0.9`,
];

export const sklearn = (model: ModelData): string[] => {
	const declaredFile = model.config?.sklearn?.model?.file;
	if (model.tags.includes("skops")) {
		if (!declaredFile) {
			return [`# ⚠️ Model filename not specified in config.json`];
		}
		// some skops repos declare no model_format for a pickled file (e.g. julien-c/skops-digits), which skops.io cannot read
		if (model.config?.sklearn?.model_format === "pickle" || SKLEARN_PICKLE_FILE.test(declaredFile)) {
			return sklearnPickle(model, declaredFile);
		}
		return skopsFormat(model, declaredFile);
	}
	// repos pushed without skops often still declare their filename in config.json; it is only trusted when it names a
	// pickle, since some hand-written configs carry typos (e.g. "sklean_model.jpblib" next to a real sklearn_model.joblib)
	return sklearnPickle(
		model,
		declaredFile && SKLEARN_PICKLE_FILE.test(declaredFile) ? declaredFile : "sklearn_model.joblib",
	);
};

export const stable_audio_tools = (model: ModelData): string[] => [
	`import torch
import torchaudio
from einops import rearrange
from stable_audio_tools import get_pretrained_model
from stable_audio_tools.inference.generation import generate_diffusion_cond

device = "cuda" if torch.cuda.is_available() else "cpu"

# Download model
model, model_config = get_pretrained_model("${model.id}")
sample_rate = model_config["sample_rate"]
sample_size = model_config["sample_size"]

model = model.to(device)

# Set up text and timing conditioning
conditioning = [{
	"prompt": "128 BPM tech house drum loop",
}]

# Generate stereo audio
output = generate_diffusion_cond(
	model,
	conditioning=conditioning,
	sample_size=sample_size,
	device=device
)

# Rearrange audio batch to a single sequence
output = rearrange(output, "b d n -> d (b n)")

# Peak normalize, clip, convert to int16, and save to file
output = output.to(torch.float32).div(torch.max(torch.abs(output))).clamp(-1, 1).mul(32767).to(torch.int16).cpu()
torchaudio.save("output.wav", output, sample_rate)`,
];

export const euphon_vad_r = (model: ModelData): string[] => [
	`# pip install euphon-vad-r
from euphon_vadr import Listener

listener = Listener.from_pretrained("${model.id}")

# 16 kHz mono float32 audio, in chunks of any size
for user_chunk, agent_chunk in audio_stream():
    for event in listener.push(user_chunk, agent_chunk):
        print(event.to_json())  # speech_start, end_of_turn, barge_in, backchannel, ...`,
];

export const fastai = (model: ModelData): string[] => [
	`from huggingface_hub import from_pretrained_fastai

learn = from_pretrained_fastai("${model.id}")`,
];

export const sam2 = (model: ModelData): string[] => {
	const image_predictor = `# Use SAM2 with images
import torch
from sam2.sam2_image_predictor import SAM2ImagePredictor

predictor = SAM2ImagePredictor.from_pretrained("${model.id}")

with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
    predictor.set_image(<your_image>)
    masks, _, _ = predictor.predict(<input_prompts>)`;

	const video_predictor = `# Use SAM2 with videos
import torch
from sam2.sam2_video_predictor import SAM2VideoPredictor

predictor = SAM2VideoPredictor.from_pretrained("${model.id}")

with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
    state = predictor.init_state(<your_video>)

    # add new prompts and instantly get the output on the same frame
    frame_idx, object_ids, masks = predictor.add_new_points(state, <your_prompts>)

    # propagate the prompts to get masklets throughout the video
    for frame_idx, object_ids, masks in predictor.propagate_in_video(state):
        ...`;
	return [image_predictor, video_predictor];
};

export const sam_3d_objects = (model: ModelData): string[] => [
	`from inference import Inference, load_image, load_single_mask
from huggingface_hub import snapshot_download

# pipeline.yaml loads the other checkpoints from its own folder, so download all of checkpoints/
local_dir = snapshot_download("${model.id}", allow_patterns=["checkpoints/*"])
inference = Inference(f"{local_dir}/checkpoints/pipeline.yaml", compile=False)

image = load_image("path_to_image.png")
mask = load_single_mask("path_to_mask.png", index=14)

output = inference(image, mask)`,
];

export const sam_3d_body = (model: ModelData): string[] => [
	`import cv2
import numpy as np
from notebook.utils import setup_sam_3d_body
from tools.vis_utils import visualize_sample_together

estimator = setup_sam_3d_body("${model.id}")

img_bgr = cv2.imread("path/to/image.jpg")
outputs = estimator.process_one_image(cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB))

rend_img = visualize_sample_together(img_bgr, outputs, estimator.faces)
cv2.imwrite("output.jpg", rend_img.astype(np.uint8))`,
];

export const sampleFactory = (model: ModelData): string[] => [
	`python -m sample_factory.huggingface.load_from_hub -r ${model.id} -d ./train_dir`,
];

function get_widget_examples_from_st_model(model: ModelData): string[] | undefined {
	const widgetExample = model.widgetData?.[0] as WidgetExampleSentenceSimilarityInput | undefined;
	if (widgetExample?.source_sentence && widgetExample?.sentences?.length) {
		return [widgetExample.source_sentence, ...widgetExample.sentences];
	}
}

export const aneforge = (model: ModelData): string[] => {
	const header = "# Run this model on the Apple Neural Engine, without CoreML.";
	if (model.pipeline_tag === "text-generation") {
		return [
			`${header}
import aneforge as af
from transformers import AutoTokenizer

tok = AutoTokenizer.from_pretrained("${model.id}")
model = af.load_llm("${model.id}")            # prefill + resident-KV-cache decode on the ANE
ids = tok.encode("The Neural Engine is")
print(tok.decode(model.generate(ids, max_new_tokens=20)))`,
		];
	}
	if (model.pipeline_tag === "zero-shot-image-classification" || model.tags.includes("clip")) {
		return [
			`${header}
import aneforge as af

clip = af.load_clip("${model.id}")
labels = clip.classify(image, ["a photo of a cat", "a photo of a dog"])  # image: a PIL.Image; zero-shot (label, prob)`,
		];
	}
	if (model.tags.includes("resnet")) {
		return [
			`${header}
import aneforge as af

net = af.load_resnet("${model.id}")             # BatchNorm folded into the preceding conv at load
logits = net(pixels)                          # pixels: a preprocessed [1, 3, 224, 224] float32 batch -> [1, 1000]`,
		];
	}
	if (model.pipeline_tag === "image-classification") {
		return [
			`${header}
import aneforge as af

vit = af.load_vit("${model.id}")
labels = vit.classify(image)                  # image: a PIL.Image; returns top-k (label, logit)`,
		];
	}
	if (model.pipeline_tag === "automatic-speech-recognition") {
		return [
			`${header}
import aneforge as af

asr = af.load_whisper("${model.id}")
text = asr.transcribe(audio)                  # audio: a 16 kHz mono float32 waveform`,
		];
	}
	return [
		`# Run this model's encoder on the Apple Neural Engine, without CoreML.
from aneforge.sentence_transformers import SentenceTransformer

model = SentenceTransformer("${model.id}")
embeddings = model.encode(["Hello from the Neural Engine"], normalize_embeddings=True)`,
	];
};

export const segmento = (model: ModelData): string[] => [
	`git clone https://github.com/halleewong/Segmento
cd Segmento
pip install -e .`,
	`from segmento import SegmentoPredictor

predictor = SegmentoPredictor.from_pretrained("${model.id}", device="cuda")
# context set: images and label maps (0 = background), as file paths (NIfTI, MGH, NRRD) or voxel volumes
predictor.set_context(["ctx1_image.nii.gz", "ctx2_image.nii.gz"], ["ctx1_label.nii.gz", "ctx2_label.nii.gz"])
pred = predictor.predict("target_image.nii.gz")  # label map on the target's voxel grid
pred.save("target_pred.nii.gz")`,
];

export const sentenceTransformers = (model: ModelData): string[] => {
	const remote_code_snippet = model.tags.includes(TAG_CUSTOM_CODE) ? ", trust_remote_code=True" : "";

	if (model.tags.includes("PyLate")) {
		return [
			`from pylate import models

queries = [
    "Which planet is known as the Red Planet?",
    "What is the largest planet in our solar system?",
]

documents = [
    ["Mars is the Red Planet.", "Venus is Earth's twin."],
    ["Jupiter is the largest planet.", "Saturn has rings."],
]

model = models.ColBERT(model_name_or_path="${model.id}")

queries_emb = model.encode(queries, is_query=True)
docs_emb = model.encode(documents, is_query=False)`,
		];
	}

	// Rerankers saved in the CrossEncoder format are often tagged text-classification rather than text-ranking;
	// their architecture still identifies them (e.g. BAAI/bge-reranker-v2-m3). SetFit models can share that shape but
	// are bi-encoders with a separate head.
	const isCrossEncoder =
		model.tags.includes("cross-encoder") ||
		model.pipeline_tag == "text-ranking" ||
		(model.pipeline_tag === "text-classification" &&
			!model.tags.includes("setfit") &&
			(model.config?.architectures ?? []).some((arch) => arch.endsWith("ForSequenceClassification")));

	if (isCrossEncoder) {
		return [
			`from sentence_transformers import CrossEncoder

model = CrossEncoder("${model.id}"${remote_code_snippet})

query = "Which planet is known as the Red Planet?"
passages = [
	"Venus is often called Earth's twin because of its similar size and proximity.",
	"Mars, known for its reddish appearance, is often referred to as the Red Planet.",
	"Jupiter, the largest planet in our solar system, has a prominent red spot.",
	"Saturn, famous for its rings, is sometimes mistaken for the Red Planet."
]

scores = model.predict([(query, passage) for passage in passages])
print(scores)`,
		];
	}

	// sentence-transformers tags SparseEncoder repos (SPLADE & co) with "sparse-encoder" and MultiVectorEncoder repos
	// (ColBERT & co) with "multi-vector" when pushing them; both encode queries and documents separately
	const retrievalEncoder = model.tags.includes("sparse-encoder")
		? "SparseEncoder"
		: model.tags.includes("multi-vector")
			? "MultiVectorEncoder"
			: undefined;
	if (retrievalEncoder) {
		return [
			`from sentence_transformers import ${retrievalEncoder}

model = ${retrievalEncoder}("${model.id}"${remote_code_snippet})

queries = ["Which planet is known as the Red Planet?"]
documents = [
	"Venus is often called Earth's twin because of its similar size and proximity.",
	"Mars, known for its reddish appearance, is often referred to as the Red Planet.",
	"Jupiter, the largest planet in our solar system, has a prominent red spot.",
]

query_embeddings = model.encode_query(queries)
document_embeddings = model.encode_document(documents)

similarities = model.similarity(query_embeddings, document_embeddings)
print(similarities)`,
		];
	}

	const exampleSentences = get_widget_examples_from_st_model(model) ?? [
		"The weather is lovely today.",
		"It's so sunny outside!",
		"He drove to the stadium.",
	];

	return [
		`from sentence_transformers import SentenceTransformer

model = SentenceTransformer("${model.id}"${remote_code_snippet})

sentences = ${JSON.stringify(exampleSentences, null, 4)}
embeddings = model.encode(sentences)

similarities = model.similarity(embeddings, embeddings)
print(similarities.shape)
# [${exampleSentences.length}, ${exampleSentences.length}]`,
	];
};

export const setfit = (model: ModelData): string[] => [
	`from setfit import SetFitModel

model = SetFitModel.from_pretrained("${model.id}")

preds = model.predict(["i loved the spiderman movie!", "pineapple on pizza is the worst"])
print(preds)`,
];

export const spacy = (model: ModelData): string[] => [
	`!pip install https://huggingface.co/${model.id}/resolve/main/${nameWithoutNamespace(model.id)}-any-py3-none-any.whl

# Using spacy.load().
import spacy
nlp = spacy.load("${nameWithoutNamespace(model.id)}")

# Importing as module.
import ${nameWithoutNamespace(model.id)}
nlp = ${nameWithoutNamespace(model.id)}.load()`,
];

export const span_marker = (model: ModelData): string[] => [
	`from span_marker import SpanMarkerModel

model = SpanMarkerModel.from_pretrained("${model.id}")

entities = model.predict("Amelia Earhart flew her single engine Lockheed Vega 5B across the Atlantic to Paris.")
print(entities)`,
];

export const sparrowVision = (model: ModelData): string[] => [
	`pip install -U sparrow-vision`,
	`from sparrow import Sparrow

model = Sparrow.from_pretrained("${model.id}")
result = model("photo.jpg")[0]
result.save("prediction.jpg")`,
];

export const stanza = (model: ModelData): string[] => [
	`import stanza

stanza.download("${nameWithoutNamespace(model.id).replace("stanza-", "")}")
nlp = stanza.Pipeline("${nameWithoutNamespace(model.id).replace("stanza-", "")}")`,
];

export const strandsDecider = (model: ModelData): string[] => [
	`# pip install strands-decider
strands-decider ask ${model.id} \\
  --state "Help! My payouts have been failing for 3 days!" \\
  --choice "Which team should handle this?=billing,sales,retail" \\
  --noul "Does this convey urgency?"`,
];

const speechBrainMethod = (speechbrainInterface: string) => {
	switch (speechbrainInterface) {
		case "EncoderClassifier":
			return "classify_file";
		case "EncoderDecoderASR":
		case "EncoderASR":
			return "transcribe_file";
		case "SpectralMaskEnhancement":
			return "enhance_file";
		case "SepformerSeparation":
			return "separate_file";
		case "SpeakerRecognition":
			return "verify_files";
		default:
			return undefined;
	}
};

export const speechbrain = (model: ModelData): string[] => {
	const speechbrainInterface = model.config?.speechbrain?.speechbrain_interface;
	if (speechbrainInterface === undefined) {
		return [`# interface not specified in config.json`];
	}

	const speechbrainMethod = speechBrainMethod(speechbrainInterface);
	if (speechbrainMethod === undefined) {
		return [`# interface in config.json invalid`];
	}

	// speaker verification compares two recordings
	const methodArgs = speechbrainMethod === "verify_files" ? '"speaker1.wav", "speaker2.wav"' : '"file.wav"';
	return [
		`from speechbrain.pretrained import ${speechbrainInterface}
model = ${speechbrainInterface}.from_hparams(
  "${model.id}"
)
model.${speechbrainMethod}(${methodArgs})`,
	];
};

export const terratorch = (model: ModelData): string[] => [
	`from terratorch.registry import BACKBONE_REGISTRY

model = BACKBONE_REGISTRY.build("${model.id}")`,
];

const hasChatTemplate = (model: ModelData): boolean =>
	model.config?.tokenizer_config?.chat_template !== undefined ||
	model.config?.processor_config?.chat_template !== undefined ||
	model.config?.chat_template_jinja !== undefined;

// timm config.json is not a transformers config (no model_type / architectures), so the Hub
// reports transformersInfo as { auto_model: "AutoModel" } and drops the image processor.
// The timm wrapper still loads through the same Auto classes as a native vision model.
const transformersSnippetInfo = (model: ModelData): TransformersInfo | undefined => {
	if (model.library_name === "timm") {
		if (model.pipeline_tag === "image-classification") {
			return {
				...model.transformersInfo,
				auto_model: "AutoModelForImageClassification",
				processor: "AutoImageProcessor",
			};
		}
		if (model.pipeline_tag === "image-feature-extraction") {
			return {
				...model.transformersInfo,
				auto_model: "AutoModel",
				processor: "AutoImageProcessor",
			};
		}
	}
	return model.transformersInfo;
};

// interpolated as a Python class name (and into RegExps in pruna_transformers), so a non-identifier is treated as absent
const autoModelClass = (model: ModelData): string | undefined => {
	const autoModel = transformersSnippetInfo(model)?.auto_model;
	return autoModel && isValidIdentifier(autoModel) ? autoModel : undefined;
};

const transformersDecisionSnippet = (model: ModelData, remote_code_snippet: string): string =>
	[
		"from transformers import pipeline",
		"",
		`decide = pipeline("decision", model="${model.id}"` + remote_code_snippet + ")",
		"decision = decide(",
		"    {",
		'        "state": "I was charged twice for my order and want a refund.",',
		'        "questions": {',
		'            "department": {',
		'                "type": "choice",',
		'                "instructions": "Which team should handle this?",',
		'                "criteria": {',
		'                    "billing": "Payments and refunds",',
		'                    "technical": "Bugs and technical issues",',
		'                    "sales": "Pricing and subscriptions",',
		"                },",
		"            },",
		"        },",
		"    }",
		")",
	].join("\n");

export const transformers = (model: ModelData): string[] => {
	const remote_code_snippet = model.tags.includes(TAG_CUSTOM_CODE) ? ", trust_remote_code=True" : "";

	const info = transformersSnippetInfo(model);
	if (!info) {
		return [`# ⚠️ Type of model unknown`];
	}
	const auto_model = autoModelClass(model) ?? "AutoModel";
	if (auto_model == "AutoModelForDecision") {
		return [transformersDecisionSnippet(model, remote_code_snippet)];
	}

	const autoSnippet = [];
	if (info.processor) {
		const processorVarName =
			info.processor === "AutoTokenizer"
				? "tokenizer"
				: info.processor === "AutoFeatureExtractor"
					? "extractor"
					: "processor";
		autoSnippet.push(
			"# pip install -U transformers accelerate",
			"# Load model directly",
			`from transformers import ${info.processor}, ${auto_model}`,
			"",
			`${processorVarName} = ${info.processor}.from_pretrained("${model.id}"` + remote_code_snippet + ")",
			`model = ${auto_model}.from_pretrained("${model.id}"` + remote_code_snippet + ', device_map="auto")',
		);
		if (model.tags.includes("conversational") && hasChatTemplate(model)) {
			if (model.tags.includes("image-text-to-text")) {
				autoSnippet.push(
					"messages = [",
					[
						"    {",
						'        "role": "user",',
						'        "content": [',
						'            {"type": "image", "url": "https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/p-blog/candy.JPG"},',
						'            {"type": "text", "text": "What animal is on the candy?"}',
						"        ]",
						"    },",
					].join("\n"),
					"]",
				);
			} else {
				autoSnippet.push("messages = [", '    {"role": "user", "content": "Who are you?"},', "]");
			}
			autoSnippet.push(
				`inputs = ${processorVarName}.apply_chat_template(`,
				"	messages,",
				"	add_generation_prompt=True,",
				"	tokenize=True,",
				"	return_dict=True,",
				'	return_tensors="pt",',
				").to(model.device)",
				"",
				"outputs = model.generate(**inputs, max_new_tokens=256)",
				`print(${processorVarName}.decode(outputs[0][inputs["input_ids"].shape[-1]:]))`,
			);
		}
	} else {
		autoSnippet.push(
			"# pip install -U transformers accelerate",
			"# Load model directly",
			`from transformers import ${auto_model}`,
			`model = ${auto_model}.from_pretrained("${model.id}"` + remote_code_snippet + ', device_map="auto")',
		);
	}

	if (model.pipeline_tag && LIBRARY_TASK_MAPPING.transformers?.includes(model.pipeline_tag)) {
		const pipelineSnippet = ["# Use a pipeline as a high-level helper"];
		if (REMOVED_IN_V5_TRANSFORMERS_PIPELINES.includes(model.pipeline_tag)) {
			pipelineSnippet.push(
				`# Warning: Pipeline type "${model.pipeline_tag}" is no longer supported in transformers v5.`,
				`# You must load the model directly (see below) or downgrade to v4.x with:`,
				`# pip install "transformers<5.0.0"`,
			);
		}

		pipelineSnippet.push(
			"from transformers import pipeline",
			"",
			`pipe = pipeline("${model.pipeline_tag}", model="${model.id}"` + remote_code_snippet + ")",
		);

		if (model.tags.includes("conversational") && hasChatTemplate(model)) {
			if (model.tags.includes("image-text-to-text")) {
				pipelineSnippet.push(
					"messages = [",
					[
						"    {",
						'        "role": "user",',
						'        "content": [',
						'            {"type": "image", "url": "https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/p-blog/candy.JPG"},',
						'            {"type": "text", "text": "What animal is on the candy?"}',
						"        ]",
						"    },",
					].join("\n"),
					"]",
				);
				pipelineSnippet.push("pipe(text=messages)");
			} else {
				pipelineSnippet.push("messages = [", '    {"role": "user", "content": "Who are you?"},', "]");
				pipelineSnippet.push("pipe(messages)");
			}
		} else if (model.pipeline_tag === "zero-shot-image-classification") {
			pipelineSnippet.push(
				"pipe(",
				'    "https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/hub/parrots.png",',
				'    candidate_labels=["animals", "humans", "landscape"],',
				")",
			);
		} else if (model.pipeline_tag === "image-classification") {
			pipelineSnippet.push(
				'pipe("https://huggingface.co/datasets/huggingface/documentation-images/resolve/main/hub/parrots.png")',
			);
		}

		return [pipelineSnippet.join("\n"), autoSnippet.join("\n")];
	}
	return [autoSnippet.join("\n")];
};

// Hub tasks that transformers.js exposes under a different pipeline() task name
const TRANSFORMERS_JS_TASK_ALIASES: Record<string, string> = {
	"sentence-similarity": "feature-extraction",
};

export const transformersJS = (model: ModelData): string[] => {
	if (!model.pipeline_tag) {
		return [`// ⚠️ Unknown pipeline tag`];
	}

	const libName = "@huggingface/transformers";

	// Rerankers score (query, document) pairs. The text-classification pipeline cannot take pairs and applies a softmax
	// over their single logit, so every score comes out as 1; the model is called directly instead.
	if (model.pipeline_tag === "text-ranking") {
		return [
			`// npm i ${libName}
import { AutoTokenizer, AutoModelForSequenceClassification } from '${libName}';

const tokenizer = await AutoTokenizer.from_pretrained('${model.id}');
const model = await AutoModelForSequenceClassification.from_pretrained('${model.id}');

const query = 'Which planet is known as the Red Planet?';
const documents = [
	'Mars, known for its reddish appearance, is often referred to as the Red Planet.',
	'Venus is often called the twin of Earth because of its similar size and proximity.',
];

const inputs = tokenizer(new Array(documents.length).fill(query), { text_pair: documents, padding: true, truncation: true });
const { logits } = await model(inputs);
console.log(logits.sigmoid().tolist()); // one relevance score per document`,
		];
	}

	// transformers.js has no keypoint-detection pipeline (pipeline('keypoint-detection') throws "Unsupported pipeline"),
	// so pose estimation models such as ViTPose are run directly and their heatmaps are post-processed instead.
	if (model.pipeline_tag === "keypoint-detection") {
		return [
			`// npm i ${libName}
import { AutoModel, AutoImageProcessor, RawImage } from '${libName}';

const model = await AutoModel.from_pretrained('${model.id}');
const processor = await AutoImageProcessor.from_pretrained('${model.id}');

const image = await RawImage.read('https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/ryan-gosling.jpg');
const inputs = await processor(image);
const { heatmaps } = await model(inputs);

// ViTPose is a top-down model: pass one box per person, in COCO format [x, y, width, height]
const boxes = [[[0, 0, image.width, image.height]]];
const results = processor.post_process_pose_estimation(heatmaps, boxes)[0][0];
console.log(results); // { bbox, scores, labels, keypoints }`,
		];
	}

	const task = TRANSFORMERS_JS_TASK_ALIASES[model.pipeline_tag] ?? model.pipeline_tag;

	return [
		`// npm i ${libName}
import { pipeline } from '${libName}';

// Allocate pipeline
const pipe = await pipeline('${task}', '${model.id}');`,
	];
};

const PEFT_TASK_TYPE_TO_AUTO_CLASS: Record<string, string> = {
	CAUSAL_LM: "AutoModelForCausalLM",
	SEQ_2_SEQ_LM: "AutoModelForSeq2SeqLM",
	TOKEN_CLS: "AutoModelForTokenClassification",
	SEQ_CLS: "AutoModelForSequenceClassification",
	QUESTION_ANS: "AutoModelForQuestionAnswering",
	// transformers has no AutoModelForFeatureExtraction; PEFT's own AutoPeftModelForFeatureExtraction resolves to AutoModel
	FEATURE_EXTRACTION: "AutoModel",
};

// PEFT has no speech-specific task type: Whisper-style adapters are tagged SEQ_2_SEQ_LM, but transformers registers
// Whisper and Speech2Text only under AutoModelForSpeechSeq2Seq (SeamlessM4T is under both seq2seq auto classes, SpeechT5
// under the speech-to-text and text-to-spectrogram ones).
// Other audio seq2seq models (Qwen2-Audio, GLM-ASR) stay under AutoModelForSeq2SeqLM, so the base model name is the
// main signal. Matched against Hub repo ids, which are hyphenated (facebook/s2t-small-librispeech-asr,
// facebook/seamless-m4t-v2-large), not against transformers model_type identifiers.
const PEFT_SPEECH_TO_TEXT_BASE_MODEL = /whisper|\bs2t\b|speech[-_]to[-_]text/i;
// SeamlessM4T also has a text-to-text head under AutoModelForSeq2SeqLM, which text translation adapters need; most
// SeamlessM4T adapters on the Hub are speech ones, so the speech class stays the default when no text task is declared.
const PEFT_SEAMLESS_M4T_BASE_MODEL = /seamless[-_]m4t/i;
const PEFT_TEXT_TASKS = ["translation", "text2text-generation", "summarization"];
// SpeechT5 checkpoints are overwhelmingly text-to-speech fine-tunes (often without "tts" in their name), which load
// with AutoModelForTextToSpectrogram; AutoModelForSpeechSeq2Seq would silently load the speech-to-text head, so only
// ASR bases or adapters get it.
const PEFT_SPEECHT5_BASE_MODEL = /speecht5/i;

const declaresTask = (model: ModelData, task: string): boolean =>
	model.pipeline_tag === task || model.tags.includes(task);

// the auto class a SEQ_2_SEQ_LM adapter needs when its base is a speech model, undefined for text seq2seq bases
const peftSpeechAutoClass = (model: ModelData, baseModel: string): string | undefined => {
	if (PEFT_SPEECH_TO_TEXT_BASE_MODEL.test(baseModel)) {
		return "AutoModelForSpeechSeq2Seq";
	}
	if (PEFT_SEAMLESS_M4T_BASE_MODEL.test(baseModel)) {
		return PEFT_TEXT_TASKS.some((task) => declaresTask(model, task)) ? undefined : "AutoModelForSpeechSeq2Seq";
	}
	if (PEFT_SPEECHT5_BASE_MODEL.test(baseModel)) {
		const isAsr = /(?:^|[^a-z])asr(?:[^a-z]|$)/i.test(baseModel) || declaresTask(model, "automatic-speech-recognition");
		return isAsr ? "AutoModelForSpeechSeq2Seq" : "AutoModelForTextToSpectrogram";
	}
	return undefined;
};

export const peft = (model: ModelData): string[] => {
	const { base_model_name_or_path: peftBaseModel, task_type: peftTaskType } = model.config?.peft ?? {};
	let autoClass = peftTaskType ? PEFT_TASK_TYPE_TO_AUTO_CLASS[peftTaskType] : undefined;
	if (!autoClass) {
		return [`Task type is invalid.`];
	}
	// adapter_config.json sometimes omits the base model; the model card's base_model is the next best source
	const cardBaseModel = Array.isArray(model.cardData?.base_model)
		? model.cardData.base_model[0]
		: model.cardData?.base_model;
	const baseModel = peftBaseModel || cardBaseModel;
	if (!baseModel) {
		return [`Base model is not found.`];
	}
	if (peftTaskType === "SEQ_2_SEQ_LM") {
		autoClass = peftSpeechAutoClass(model, baseModel) ?? autoClass;
	}

	if (autoClass === "AutoModelForTextToSpectrogram") {
		return [
			`from peft import PeftConfig, PeftModel
from transformers import AutoModelForTextToSpectrogram

base_model = AutoModelForTextToSpectrogram.from_pretrained("${escapeStringForJson(baseModel)}")
# PEFT's seq2seq wrapper needs generate(), which SpeechT5's text-to-speech model lacks: load the adapter without its task type
config = PeftConfig.from_pretrained("${model.id}")
config.task_type = None
model = PeftModel.from_pretrained(base_model, "${model.id}", config=config)`,
		];
	}

	return [
		`from peft import PeftModel
from transformers import ${autoClass}

base_model = ${autoClass}.from_pretrained("${escapeStringForJson(baseModel)}")
model = PeftModel.from_pretrained(base_model, "${model.id}")`,
	];
};

export const fasttext = (model: ModelData): string[] => [
	`from huggingface_hub import hf_hub_download
import fasttext

model = fasttext.load_model(hf_hub_download("${model.id}", "model.bin"))`,
];

export const stableBaselines3 = (model: ModelData): string[] => [
	`from huggingface_sb3 import load_from_hub
checkpoint = load_from_hub(
	repo_id="${model.id}",
	filename="{MODEL FILENAME}.zip",
)`,
];

const nemoDomainResolver = (domain: string, model: ModelData): string[] | undefined => {
	switch (domain) {
		case "ASR":
			return [
				`import nemo.collections.asr as nemo_asr
asr_model = nemo_asr.models.ASRModel.from_pretrained("${model.id}")

transcriptions = asr_model.transcribe(["file.wav"])`,
			];
		default:
			return undefined;
	}
};

export const mlAgents = (model: ModelData): string[] => [
	`mlagents-load-from-hf --repo-id="${model.id}" --local-dir="./downloads"`,
];

export const sentis = (/* model: ModelData */): string[] => [
	`string modelName = "[Your model name here].sentis";
Model model = ModelLoader.Load(Application.streamingAssetsPath + "/" + modelName);
IWorker engine = WorkerFactory.CreateWorker(BackendType.GPUCompute, model);
// Please see provided C# file for more details
`,
];

export const sana = (model: ModelData): string[] => {
	if (model.id.includes("SANA-Video_2.5")) {
		return [
			`# git clone https://github.com/NVlabs/Sana && cd Sana && ./environment_setup.sh sana
# Text to 768p video with synchronized stereo audio, 8-step few-step model
python inference_video_scripts/inference_sana_video25.py \\
    --config configs/sana_video25/SanaVideo25_768p.yaml \\
    --prompt "A chef tastes a sauce in a busy kitchen and says it needs a pinch more salt." \\
    --fewstep`,
		];
	}
	return [
		`
# Load the model and infer image from text
import torch
from app.sana_pipeline import SanaPipeline
from torchvision.utils import save_image

sana = SanaPipeline("configs/sana_config/1024ms/Sana_1600M_img1024.yaml")
sana.from_pretrained("hf://${model.id}")

image = sana(
    prompt='a cyberpunk cat with a neon sign that says "Sana"',
    height=1024,
    width=1024,
    guidance_scale=5.0,
    pag_guidance_scale=2.0,
    num_inference_steps=18,
) `,
	];
};

export const versormt = (model: ModelData): string[] => [
	`# pip install versormt
from versormt import Translator

translator = Translator.from_pretrained("${model.id}")
translator.translate("Where is the train station?", src="en", tgt="pl")`,
];

export const vibevoice = (model: ModelData): string[] => [
	`import torch, soundfile as sf, librosa, numpy as np
from vibevoice.processor.vibevoice_processor import VibeVoiceProcessor
from vibevoice.modular.modeling_vibevoice_inference import VibeVoiceForConditionalGenerationInference

# Load voice sample (should be 24kHz mono)
voice, sr = sf.read("path/to/voice_sample.wav")
if voice.ndim > 1: voice = voice.mean(axis=1)
if sr != 24000: voice = librosa.resample(voice, sr, 24000)

processor = VibeVoiceProcessor.from_pretrained("${model.id}")
model = VibeVoiceForConditionalGenerationInference.from_pretrained(
    "${model.id}", torch_dtype=torch.bfloat16
).to("cuda").eval()
model.set_ddpm_inference_steps(5)

inputs = processor(text=["Speaker 0: Hello!\\nSpeaker 1: Hi there!"],
                   voice_samples=[[voice]], return_tensors="pt")
audio = model.generate(**inputs, cfg_scale=1.3,
                       tokenizer=processor.tokenizer).speech_outputs[0]
sf.write("output.wav", audio.cpu().numpy().squeeze(), 24000)`,
];

export const videoprism = (model: ModelData): string[] => [
	`# Install from https://github.com/google-deepmind/videoprism
import jax
from videoprism import models as vp

flax_model = vp.get_model("${model.id}")
loaded_state = vp.load_pretrained_weights("${model.id}")

@jax.jit
def forward_fn(inputs, train=False):
  return flax_model.apply(loaded_state, inputs, train=train)`,
];

export const vfimamba = (model: ModelData): string[] => [
	`from Trainer_finetune import Model

model = Model.from_pretrained("${model.id}")`,
];

export const lvface = (model: ModelData): string[] => [
	`from huggingface_hub import hf_hub_download
from inference_onnx import LVFaceONNXInferencer

model_path = hf_hub_download("${model.id}", "LVFace-L_Glint360K/LVFace-L_Glint360K.onnx")
inferencer = LVFaceONNXInferencer(model_path, use_gpu=True)
img_path = 'path/to/image1.jpg'
embedding = inferencer.infer_from_image(img_path)`,
];

export const voicecraft = (model: ModelData): string[] => [
	`from voicecraft import VoiceCraft

model = VoiceCraft.from_pretrained("${model.id}")`,
];

export const voxcpm = (model: ModelData): string[] => [
	`import soundfile as sf
from voxcpm import VoxCPM

model = VoxCPM.from_pretrained("${model.id}")

wav = model.generate(
    text="VoxCPM is an innovative end-to-end TTS model from ModelBest, designed to generate highly expressive speech.",
    prompt_wav_path=None,      # optional: path to a prompt speech for voice cloning
    prompt_text=None,          # optional: reference text
    cfg_value=2.0,             # LM guidance on LocDiT, higher for better adherence to the prompt, but maybe worse
    inference_timesteps=10,   # LocDiT inference timesteps, higher for better result, lower for fast speed
    normalize=True,           # enable external TN tool
    denoise=True,             # enable external Denoise tool
    retry_badcase=True,        # enable retrying mode for some bad cases (unstoppable)
    retry_badcase_max_times=3,  # maximum retrying times
    retry_badcase_ratio_threshold=6.0, # maximum length restriction for bad case detection (simple but effective), it could be adjusted for slow pace speech
)

sf.write("output.wav", wav, 16000)
print("saved: output.wav")`,
];

export const vui = (): string[] => [
	`# !pip install git+https://github.com/fluxions-ai/vui

import torchaudio

from vui.legacy import Vui, render

model = Vui.from_pretrained().cuda()
waveform = render(
    model,
    "Hey, here is some random stuff, usually something quite long as the shorter the text the less likely the model can cope!",
)
print(waveform.shape)
torchaudio.save("out.wav", waveform[0], 22050)
`,
];

export const chattts = (): string[] => [
	`import ChatTTS
import torch
import torchaudio

chat = ChatTTS.Chat()
chat.load(compile=False) # Set to True for better performance

texts = ["PUT YOUR TEXT HERE",]

wavs = chat.infer(texts, )

torchaudio.save("output1.wav", torch.from_numpy(wavs[0]), 24000)`,
];

export const ultralytics = (model: ModelData): string[] => {
	// the YOLOv10 fork (library "yolov10") ships its own `YOLOv10` class with a `from_pretrained` helper that reads the
	// model.safetensors it pushes. Mainline ultralytics repos often list "yolov10" among their version tags
	// (e.g. Ultralytics/YOLOv8) but only ship .pt files, so an ultralytics tag alone keeps them on the mainline loader;
	// fork pushes still tagged ultralytics are recognized by their safetensors weights.
	const isYolov10Fork =
		model.library_name === "yolov10" ||
		(model.tags.includes("yolov10") && (!model.tags.includes("ultralytics") || model.tags.includes("safetensors")));
	if (isYolov10Fork) {
		// from_pretrained reads the model.safetensors that fork pushes ship; older fork repos only ship .pt weights
		if (model.tags.includes("safetensors")) {
			return [
				`from ultralytics import YOLOv10

model = YOLOv10.from_pretrained("${model.id}")
source = 'http://images.cocodataset.org/val2017/000000039769.jpg'
model.predict(source=source, save=True)`,
			];
		}
		return [
			`from huggingface_hub import hf_hub_download
from ultralytics import YOLOv10

# pick the weights file from this repo's "Files and versions" tab
weights = hf_hub_download("${model.id}", "<weights>.pt")
model = YOLOv10(weights)
source = 'http://images.cocodataset.org/val2017/000000039769.jpg'
model.predict(source=source, save=True)`,
		];
	}

	// mainline ultralytics loads weights from a local file
	return [
		`from huggingface_hub import hf_hub_download
from ultralytics import YOLO

# pick the weights file from this repo's "Files and versions" tab
weights = hf_hub_download("${model.id}", "<weights>.pt")
model = YOLO(weights)
source = 'http://images.cocodataset.org/val2017/000000039769.jpg'
model.predict(source=source, save=True)`,
	];
};

export const birefnet = (model: ModelData): string[] => [
	`# Option 1: use with transformers

from transformers import AutoModelForImageSegmentation
birefnet = AutoModelForImageSegmentation.from_pretrained("${model.id}", trust_remote_code=True)
`,
	`# Option 2: use with BiRefNet

# Install from https://github.com/ZhengPeng7/BiRefNet

from models.birefnet import BiRefNet
model = BiRefNet.from_pretrained("${model.id}")`,
];

export const nobg = (model: ModelData): string[] => {
	const installSnippet = `pip install nobg`;
	// we check model tags and if it supports prompts we show an example for it, else we show the default example without prompts
	const predictCall = model.tags.includes("promptable")
		? `cutout = model.predict(processor, "image.jpg", "prompt")`
		: `cutout = model.predict(processor, "image.jpg")`;
	// snippet using the predict method
	const predictSnippet = `# Option 1: use via the predict method

from nobg import AutoModel, AutoProcessor

model = AutoModel.from_pretrained("${model.id}").eval()
processor = AutoProcessor.from_pretrained("${model.id}")

${predictCall}`;
	// snippet using the model and processor directly
	const manualSnippet = `# Option 2: use the model and processor directly

import torch
from loadimg import load_img
from nobg import AutoModel, AutoProcessor

model = AutoModel.from_pretrained("${model.id}").eval()
processor = AutoProcessor.from_pretrained("${model.id}")

image = load_img("image.jpg").convert("RGB")
inputs = processor(image, return_tensors="pt")

with torch.no_grad():
    outputs = model(pixel_values=inputs["pixel_values"])

alpha = processor.post_process_alpha_matting(outputs, target_sizes=[(image.height, image.width)])[0]
processor.cutout(image, alpha).save("output.png")`;

	return [installSnippet, predictSnippet, manualSnippet];
};

export const subcut = (model: ModelData): string[] => [
	`# pip install git+https://github.com/deepak-raven/SubCut.git
from subcut import SubCutPipeline

pipe = SubCutPipeline.from_pretrained("${model.id}")
alpha = pipe("wallpaper.jpg")`,
];

export const supertonic = (): string[] => [
	`from supertonic import TTS

tts = TTS(auto_download=True)

style = tts.get_voice_style(voice_name="M1")

text = "The train delay was announced at 4:45 PM on Wed, Apr 3, 2024 due to track maintenance."
wav, duration = tts.synthesize(text, voice_style=style)

tts.save_audio(wav, "output.wav")`,
];

export const swarmformer = (model: ModelData): string[] => [
	`from swarmformer import SwarmFormerModel

model = SwarmFormerModel.from_pretrained("${model.id}")
`,
];

// Unitree deploy controllers live in two repos with slightly different robot folder names:
// unitree_rl_lab (policies trained with Isaac Lab) and unitree_rl_mjlab (policies trained with mjlab).
const UNITREE_ROBOTS: Record<string, { bin: string; isaaclab?: string; mjlab?: string }> = {
	"unitree-g1-29dof": { bin: "g1_ctrl", isaaclab: "g1_29dof", mjlab: "g1" },
	"unitree-g1-23dof": { bin: "g1_ctrl", isaaclab: "g1_23dof", mjlab: "g1_23dof" },
	"unitree-go2": { bin: "go2_ctrl", isaaclab: "go2", mjlab: "go2" },
	"unitree-go2w": { bin: "go2w_ctrl", isaaclab: "go2w" },
	"unitree-h1": { bin: "h1_ctrl", isaaclab: "h1" },
	"unitree-h1-2": { bin: "h1_2_ctrl", isaaclab: "h1_2", mjlab: "h1_2" },
	"unitree-b2": { bin: "b2_ctrl", isaaclab: "b2" },
	"unitree-a2": { bin: "a2_ctrl", mjlab: "a2" },
	"unitree-r1": { bin: "r1_ctrl", mjlab: "r1" },
};

export const unitree = (model: ModelData): string[] => {
	// Everything comes from the model card tags: unitree-<robot>, isaaclab | mjlab, velocity | mimic
	const framework = model.tags.includes("mjlab") ? "mjlab" : "isaaclab";
	const repo = framework === "mjlab" ? "unitree_rl_mjlab" : "unitree_rl_lab";
	const robotTags = Object.keys(UNITREE_ROBOTS).filter((tag) => model.tags.includes(tag));
	const robot = robotTags.length === 1 ? UNITREE_ROBOTS[robotTags[0]] : undefined;
	const dir = robot?.[framework];
	const robotDir = dir ?? "ROBOT";
	const bin = dir && robot ? robot.bin : "ROBOT_ctrl";
	const prefix = dir ? "" : `# Replace ROBOT with the robot named in the model card.\n`;
	const name = model.id.split("/").pop() ?? model.id;
	const simFlag = framework === "mjlab" ? " --network=lo" : "";

	let install: string;
	if (model.tags.includes("mimic")) {
		const policyDir = `config/policy/mimic/${name}`;
		const motion =
			framework === "mjlab"
				? `#       motion_file: ${policyDir}/params/motion.npz`
				: `#       motion_file: ${policyDir}/params/motion.csv\n#       fps: 60`;
		install = `hf download ${model.id} --local-dir ${policyDir}
# Enable the policy in config/config.yaml:
#   FSM:
#     _:
#       Mimic_Hub: {id: 110, type: Mimic}
#     Velocity:
#       transitions:
#         Mimic_Hub: LT(2s) + up.on_pressed
#     Mimic_Hub:
#       transitions:
#         Passive: LT + B.on_pressed
#         Velocity: RB + X.on_pressed
#       policy_dir: ${policyDir}/
${motion}`;
	} else {
		const velocityDir =
			framework === "mjlab" || dir === "g1_29dof"
				? "config/policy/velocity"
				: `../../../logs/rsl_rl/unitree_${robotDir}_velocity`;
		install = `# The Velocity state runs the last policy folder in ${velocityDir}
hf download ${model.id} --local-dir ${velocityDir}/v1`;
	}

	return [
		`${prefix}# 1. Get the deploy controller and the policy
git clone https://github.com/unitreerobotics/${repo}
cd ${repo}/deploy/robots/${robotDir}
${install}`,
		`# 2. Build the controller on Linux, with unitree_sdk2 and its dependencies installed
mkdir -p build && cd build && cmake .. && make`,
		`# 3. Test in simulation first: start unitree_mujoco, then run
./${bin}${simFlag}`,
		`# 4. Run on the robot, over its Ethernet interface
./${bin} --network eth0`,
	];
};

export const univa = (model: ModelData): string[] => [
	`# Follow installation instructions at https://github.com/PKU-YuanGroup/UniWorld-V1
import torch
from transformers import AutoProcessor
from univa.models.qwen2p5vl.modeling_univa_qwen2p5vl import UnivaQwen2p5VLForConditionalGeneration

model = UnivaQwen2p5VLForConditionalGeneration.from_pretrained(
    "${model.id}",
    torch_dtype=torch.bfloat16,
    attn_implementation="flash_attention_2",
).to("cuda")
processor = AutoProcessor.from_pretrained("${model.id}")
`,
];

const mlx_unknown = (model: ModelData): string[] => [
	`# Download the model from the Hub
pip install huggingface_hub[hf_xet]

hf download ${model.id} --local-dir ${nameWithoutNamespace(model.id)}`,
];

const mlxlm = (model: ModelData): string[] => [
	`# Make sure mlx-lm is installed
# pip install --upgrade mlx-lm
# if on a CUDA device, also pip install mlx[cuda]

# Generate text with mlx-lm
from mlx_lm import load, generate

model, tokenizer = load("${model.id}")

prompt = "Once upon a time in"
text = generate(model, tokenizer, prompt=prompt, verbose=True)`,
];

const mlxchat = (model: ModelData): string[] => [
	`# Make sure mlx-lm is installed
# pip install --upgrade mlx-lm

# Generate text with mlx-lm
from mlx_lm import load, generate

model, tokenizer = load("${model.id}")

prompt = "Write a story about Einstein"
messages = [{"role": "user", "content": prompt}]
prompt = tokenizer.apply_chat_template(
    messages, add_generation_prompt=True
)

text = generate(model, tokenizer, prompt=prompt, verbose=True)`,
];

const mlxvlm = (model: ModelData): string[] => [
	`# Make sure mlx-vlm is installed
# pip install --upgrade mlx-vlm

from mlx_vlm import load, generate
from mlx_vlm.prompt_utils import apply_chat_template
from mlx_vlm.utils import load_config

# Load the model
model, processor = load("${model.id}")
config = load_config("${model.id}")

# Prepare input
image = ["http://images.cocodataset.org/val2017/000000039769.jpg"]
prompt = "Describe this image."

# Apply chat template
formatted_prompt = apply_chat_template(
    processor, config, prompt, num_images=1
)

# Generate output
output = generate(model, processor, formatted_prompt, image)
print(output)`,
];

// create_model() takes a name from the mlx-image registry, not a repo id; the weights live in "mlx-vision/<name>-mlxim"
export const mlxim = (model: ModelData): string[] => [
	`from mlxim.model import create_model

model = create_model("${nameWithoutNamespace(model.id).replace(/-mlxim$/, "")}")`,
];

export const mlx = (model: ModelData): string[] => {
	if (model.pipeline_tag === "image-text-to-text") {
		return mlxvlm(model);
	}
	if (model.pipeline_tag === "text-generation") {
		if (model.tags.includes("conversational")) {
			return mlxchat(model);
		} else {
			return mlxlm(model);
		}
	}
	return mlx_unknown(model);
};

export const model2vec = (model: ModelData): string[] => [
	`from model2vec import StaticModel

model = StaticModel.from_pretrained("${model.id}")

embeddings = model.encode(["It's dangerous to go alone!", "It's a secret to everybody."])
print(embeddings.shape)`,
];

export const mobilint = (model: ModelData): string[] => {
	const modelName = nameWithoutNamespace(model.id);
	return [
		`# pip install mblt-model-zoo
from mblt_model_zoo.vision import MBLT_Engine

model = MBLT_Engine(
    model_cls="${modelName}",
    model_type="DEFAULT",
    model_path="",
    core_mode="global8",
)

try:
    image = model.preprocess("path/to/image.jpg")
    output = model(image)
    result = model.postprocess(output)
finally:
    model.dispose()
`,
	];
};

export const pruna = (model: ModelData): string[] => {
	let snippets: string[];

	if (model.tags.includes("diffusers")) {
		snippets = pruna_diffusers(model);
	} else if (model.tags.includes("transformers")) {
		snippets = pruna_transformers(model);
	} else {
		snippets = pruna_default(model);
	}

	const ensurePrunaModelImport = (snippet: string): string => {
		if (!/^from pruna import PrunaModel/m.test(snippet)) {
			return `from pruna import PrunaModel\n${snippet}`;
		}
		return snippet;
	};
	snippets = snippets.map(ensurePrunaModelImport);

	if (model.tags.includes("pruna_pro-ai")) {
		// only rewrite the import and the class name, never the repo id (an org name can contain "pruna")
		return snippets.map((snippet) =>
			snippet.replace(/^from pruna import /gm, "from pruna_pro import ").replace(/\bPrunaModel\b/g, "PrunaProModel"),
		);
	}

	return snippets;
};

const pruna_diffusers = (model: ModelData): string[] => {
	const diffusersSnippets = diffusers(model);

	return diffusersSnippets.map((snippet) =>
		snippet
			// Replace pipeline classes with PrunaModel
			.replace(/\b\w*Pipeline\w*\b/g, "PrunaModel")
			// Clean up diffusers imports containing PrunaModel
			.replace(/from diffusers import ([^,\n]*PrunaModel[^,\n]*)/g, "")
			.replace(/from diffusers import ([^,\n]+),?\s*([^,\n]*PrunaModel[^,\n]*)/g, "from diffusers import $1")
			.replace(/from diffusers import\s*(\n|$)/g, "")
			// Fix PrunaModel imports
			.replace(/from diffusers import PrunaModel/g, "from pruna import PrunaModel")
			.replace(/from diffusers import ([^,\n]+), PrunaModel/g, "from diffusers import $1")
			.replace(/from diffusers import PrunaModel, ([^,\n]+)/g, "from diffusers import $1")
			// Clean up whitespace
			.replace(/\n\n+/g, "\n")
			.trim(),
	);
};

const pruna_transformers = (model: ModelData): string[] => {
	const auto_model = autoModelClass(model);
	const transformersSnippets = transformers(model);

	// Replace pipeline with PrunaModel
	let processedSnippets = transformersSnippets.map((snippet) =>
		snippet
			.replace(/from transformers import pipeline/g, "from pruna import PrunaModel")
			.replace(/pipeline\([^)]*\)/g, `PrunaModel.from_pretrained("${model.id}")`),
	);

	// Additional cleanup if auto_model info is available
	if (auto_model) {
		processedSnippets = processedSnippets.map((snippet) =>
			snippet
				.replace(new RegExp(`from transformers import ${auto_model}\n?`, "g"), "")
				.replace(new RegExp(`${auto_model}.from_pretrained`, "g"), "PrunaModel.from_pretrained")
				.replace(new RegExp(`^.*from.*import.*(, *${auto_model})+.*$`, "gm"), (line) =>
					line.replace(new RegExp(`, *${auto_model}`, "g"), ""),
				),
		);
	}

	return processedSnippets;
};

const pruna_default = (model: ModelData): string[] => [
	`from pruna import PrunaModel
model = PrunaModel.from_pretrained("${model.id}")
`,
];

export const nemo = (model: ModelData): string[] => {
	let command: string[] | undefined = undefined;
	// Resolve the tag to a nemo domain/sub-domain
	if (model.tags.includes("automatic-speech-recognition")) {
		command = nemoDomainResolver("ASR", model);
	}

	return command ?? [`# tag did not correspond to a valid NeMo domain.`];
};

export const neurobrix = (model: ModelData): string[] => {
	const cardData = model.cardData as Record<string, unknown> | undefined;
	const baseModel = Array.isArray(model.cardData?.base_model)
		? model.cardData.base_model[0]
		: model.cardData?.base_model;
	// a leading "-" would be read as a CLI option, even quoted
	const id =
		[cardData?.neurobrix_id, baseModel].find((v): v is string => typeof v === "string" && !v.startsWith("-")) ??
		model.id;
	const quotedId = shellQuoteArg(id);
	// One argument set per pipeline, as the CLI expects them (`neurobrix run --help`).
	const args: Record<string, string> = {
		"automatic-speech-recognition": `--audio recording.wav`,
		"audio-text-to-text": `--audio recording.wav --prompt "Summarize this recording."`,
		"image-to-image": `--input-image photo.png --output result.png`,
		"image-text-to-text": `--input-image photo.jpg --prompt "What is in this image?"`,
		"any-to-any": `--mode text --input-image photo.jpg --prompt "Describe this image."`,
		"text-to-image": `--prompt "a lighthouse at dusk" --output image.png`,
		"text-to-video": `--prompt "a hot air balloon over mountains" --output video.mp4`,
		"image-to-video": `--input-image first_frame.png --prompt "the camera slowly pulls back" --output video.mp4`,
		"text-to-speech": `--prompt "Hello from my own GPU."${id === "hexgrad/Kokoro-82M" ? " --speaker af_heart" : ""} --output speech.wav`,
	};
	const run = args[model.pipeline_tag ?? ""] ?? `--prompt "Hello"`;
	return [
		`# pip install neurobrix
neurobrix import ${quotedId} --accept-license
neurobrix run --model ${quotedId} ${run}`,
	];
};

export const outetts = (model: ModelData): string[] => {
	// Don’t show this block on GGUF / ONNX mirrors
	const t = model.tags ?? [];
	if (t.includes("gguf") || t.includes("onnx")) {
		return [];
	}

	// v1.0 HF → minimal runnable snippet
	return [
		`import outetts

enum = outetts.Models("${model.id}".split("/", 1)[1])       # VERSION_1_0_SIZE_1B
cfg  = outetts.ModelConfig.auto_config(enum, outetts.Backend.HF)
tts  = outetts.Interface(cfg)

speaker = tts.load_default_speaker("EN-FEMALE-1-NEUTRAL")
tts.generate(
    outetts.GenerationConfig(
        text="Hello there, how are you doing?",
        speaker=speaker,
    )
).save("output.wav")`,
	];
};

export const pxia = (model: ModelData): string[] => [
	`from pxia import AutoModel

model = AutoModel.from_pretrained("${model.id}")`,
];

export const pythae = (model: ModelData): string[] => [
	`from pythae.models import AutoModel

model = AutoModel.load_from_hf_hub("${model.id}")`,
];

export const qwen3_tts = (model: ModelData): string[] => [
	`# pip install qwen-tts
import torch
import soundfile as sf
from qwen_tts import Qwen3TTSModel

model = Qwen3TTSModel.from_pretrained(
    "${model.id}",
    device_map="cuda:0",
    dtype=torch.bfloat16,
    attn_implementation="flash_attention_2",
)

wavs, sr = model.generate_custom_voice(
    text="Your text here.",
    language="English",
    speaker="Ryan",
    instruct="Speak in a natural tone.",
)

sf.write("output.wav", wavs[0], sr)`,
];

const musicgen = (model: ModelData): string[] => [
	`from audiocraft.models import MusicGen

model = MusicGen.get_pretrained("${model.id}")

descriptions = ['happy rock', 'energetic EDM', 'sad jazz']
wav = model.generate(descriptions)  # generates 3 samples.`,
];

const magnet = (model: ModelData): string[] => [
	`from audiocraft.models import MAGNeT

model = MAGNeT.get_pretrained("${model.id}")

descriptions = ['disco beat', 'energetic EDM', 'funky groove']
wav = model.generate(descriptions)  # generates 3 samples.`,
];

const audiogen = (model: ModelData): string[] => [
	`from audiocraft.models import AudioGen

model = AudioGen.get_pretrained("${model.id}")
model.set_generation_params(duration=5)  # generate 5 seconds.
descriptions = ['dog barking', 'sirene of an emergency vehicle', 'footsteps in a corridor']
wav = model.generate(descriptions)  # generates 3 samples.`,
];
export const anemoi = (model: ModelData): string[] => [
	`from anemoi.inference.runners.default import DefaultRunner
from anemoi.inference.config.run import RunConfiguration
# Create Configuration
config = RunConfiguration(checkpoint = {"huggingface":"${model.id}"})
# Load Runner
runner = DefaultRunner(config)`,
];

export const audiocraft = (model: ModelData): string[] => {
	if (model.tags.includes("musicgen")) {
		return musicgen(model);
	} else if (model.tags.includes("audiogen")) {
		return audiogen(model);
	} else if (model.tags.includes("magnet")) {
		return magnet(model);
	} else {
		return [`# Type of model unknown.`];
	}
};

export const whisperkit = (): string[] => [
	`# Install CLI with Homebrew on macOS device
brew install whisperkit-cli

# View all available inference options
whisperkit-cli transcribe --help

# Download and run inference using whisper base model
whisperkit-cli transcribe --audio-path /path/to/audio.mp3

# Or use your preferred model variant
whisperkit-cli transcribe --model "large-v3" --model-prefix "distil" --audio-path /path/to/audio.mp3 --verbose`,
];

export const threedtopia_xl = (model: ModelData): string[] => [
	`from threedtopia_xl.models import threedtopia_xl

model = threedtopia_xl.from_pretrained("${model.id}")
model.generate(cond="path/to/image.png")`,
];

export const hezar = (model: ModelData): string[] => [
	`from hezar import Model

model = Model.load("${model.id}")`,
];

export const yhatmodels = (model: ModelData): string[] => [
	`pip install yhatmodels`,
	`from yhatmodels import ChakraTS

model = ChakraTS.from_pretrained("${model.id}")  # downloads once, then runs offline`,
	`import numpy as np

history = 10 + np.sin(np.arange(500) / 24 * 2 * np.pi)  # any series: sales, demand, sensor readings
q = model.forecast(history, h=48)  # the next 48 steps: quantiles 0.1, 0.5 and 0.9`,
];

export const zao = (model: ModelData): string[] => [
	`# pip install zao
from zao import ZAOTransformer

zao = ZAOTransformer(weights="${model.id}")
X = zao.transform(["CC(=O)Oc1ccccc1C(=O)O", "c1ccc2[nH]ccc2c1"])
X.shape  # (2, 2048)`,
];

export const zonos = (model: ModelData): string[] => [
	`# pip install git+https://github.com/Zyphra/Zonos.git
import torchaudio
from zonos.model import Zonos
from zonos.conditioning import make_cond_dict

model = Zonos.from_pretrained("${model.id}", device="cuda")

wav, sr = torchaudio.load("speaker.wav")           # 5-10s reference clip
speaker = model.make_speaker_embedding(wav, sr)

cond  = make_cond_dict(text="Hello, world!", speaker=speaker, language="en-us")
codes = model.generate(model.prepare_conditioning(cond))

audio = model.autoencoder.decode(codes)[0].cpu()
torchaudio.save("sample.wav", audio, model.autoencoder.sampling_rate)
`,
];

export const moshi = (model: ModelData): string[] => {
	// Detect backend from model name (no distinguishing tags available)
	if (model.id.includes("-mlx")) {
		// MLX backend (macOS Apple Silicon)
		// -q flag only accepts 4 or 8, bf16 models don't use it
		const quantFlag = model.id.includes("-q4") ? " -q 4" : model.id.includes("-q8") ? " -q 8" : "";
		return [
			`# pip install moshi_mlx
# Run local inference (macOS Apple Silicon)
python -m moshi_mlx.local${quantFlag} --hf-repo "${model.id}"

# Or run with web UI
python -m moshi_mlx.local_web${quantFlag} --hf-repo "${model.id}"`,
		];
	}

	if (model.id.includes("-candle")) {
		// Rust/Candle backend
		return [
			`# pip install rustymimi
# Candle backend - see https://github.com/kyutai-labs/moshi
# for Rust installation instructions`,
		];
	}

	// PyTorch backend (default)
	return [
		`# pip install moshi
# Run the interactive web server
python -m moshi.server --hf-repo "${model.id}"
# Then open https://localhost:8998 in your browser`,
		`# pip install moshi
import torch
from moshi.models import loaders

# Load checkpoint info from HuggingFace
checkpoint = loaders.CheckpointInfo.from_hf_repo("${model.id}")

# Load the Mimi audio codec
mimi = checkpoint.get_mimi(device="cuda")
mimi.set_num_codebooks(8)

# Encode audio (24kHz, mono)
wav = torch.randn(1, 1, 24000 * 10)  # [batch, channels, samples]
with torch.no_grad():
    codes = mimi.encode(wav.cuda())
    decoded = mimi.decode(codes)`,
	];
};

//#endregion
