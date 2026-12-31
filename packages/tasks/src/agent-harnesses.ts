/**
 * Registry of AI coding agents / harnesses known to use the Hugging Face Hub.
 *
 * To add your harness, append an entry below keyed by its `id` (the name used
 * when reporting Hub activity), and list the environment variable(s) that
 * identify it.
 */
export interface AgentHarness {
	/**
	 * Human-readable name of the harness, e.g. displayed in a leaderboard.
	 */
	prettyLabel: string;
	/**
	 * URL to the harness's code repository (usually on GitHub).
	 */
	repoUrl?: string;
	/**
	 * URL to the harness's documentation or website.
	 */
	docsUrl?: string;
	/**
	 * Short description of the harness.
	 */
	description?: string;
	/**
	 * Environment variable(s) that identify this harness, mapped to the value
	 * pattern they must match. Detection matches if ANY entry matches.
	 *
	 * The value pattern is one of:
	 *  - `"*"`: the variable is set to any (non-empty) value
	 *  - `"<value>"`: the variable equals this exact value
	 *  - `"<prefix>*"`: the variable value starts with `<prefix>` (fuzzy match, resolved client-side)
	 *
	 * If not provided, the harness is detected through the standard AI_AGENT / AGENT variables only.
	 */
	envVars?: Record<string, string>;
}

/**
 * Standard environment variables that any tool can set to identify itself.
 * When one of these is set, its value is used directly as the agent `id`
 * (matched against the keys of `AGENT_HARNESSES`); unrecognized values are
 * reported as `"unknown"`.
 */
export const STANDARD_AGENT_ENV_VARS = ["AI_AGENT", "AGENT"] as const;

/**
 * Add your new agent harness here.
 *
 * /!\ IMPORTANT
 *
 * Insertion order matters for detection priority: harnesses are checked from
 * top to bottom and the first match wins. In particular, `cowork` must stay
 * before `claude-code` so the more specific signal takes priority when both
 * `CLAUDE_CODE` and `CLAUDE_CODE_IS_COWORK` are set.
 */
export const AGENT_HARNESSES = {
	antigravity: {
		prettyLabel: "Antigravity",
		docsUrl: "https://antigravity.google",
		description: "Agentic development platform from Google built around Gemini.",
		envVars: { ANTIGRAVITY_AGENT: "*" },
	},
	"augment-cli": {
		prettyLabel: "Augment CLI",
		repoUrl: "https://github.com/augmentcode/auggie",
		docsUrl: "https://www.augmentcode.com",
		description: "Auggie, the command-line coding agent from Augment Code.",
		envVars: { AUGMENT_AGENT: "*" },
	},
	cline: {
		prettyLabel: "Cline",
		repoUrl: "https://github.com/cline/cline",
		docsUrl: "https://cline.bot",
		description: "Open-source autonomous coding agent for VS Code.",
		envVars: { CLINE_ACTIVE: "*" },
	},
	cowork: {
		// must stay before `claude-code` so the more specific signal takes priority when both `CLAUDE_CODE` and `CLAUDE_CODE_IS_COWORK` are set.
		prettyLabel: "Cowork",
		docsUrl: "https://claude.com/product/cowork",
		description: "Anthropic's agent for autonomous knowledge work, built on top of Claude Code.",
		envVars: { CLAUDE_CODE_IS_COWORK: "*" },
	},
	"claude-code": {
		prettyLabel: "Claude Code",
		repoUrl: "https://github.com/anthropics/claude-code",
		docsUrl: "https://code.claude.com/docs",
		description: "Anthropic's agentic coding tool that lives in your terminal.",
		envVars: { CLAUDECODE: "*", CLAUDE_CODE: "*" },
	},
	codex: {
		prettyLabel: "Codex",
		repoUrl: "https://github.com/openai/codex",
		docsUrl: "https://developers.openai.com/codex",
		description: "OpenAI's lightweight coding agent that runs in your terminal.",
		envVars: { CODEX_SANDBOX: "*", CODEX_CI: "*", CODEX_THREAD_ID: "*" },
	},
	crush: {
		prettyLabel: "Crush",
		repoUrl: "https://github.com/charmbracelet/crush",
		docsUrl: "https://github.com/charmbracelet/crush",
		description: "Charm's open-source AI coding agent for the terminal.",
		envVars: { CRUSH: "*" },
	},
	"gemini-cli": {
		prettyLabel: "Gemini CLI",
		repoUrl: "https://github.com/google-gemini/gemini-cli",
		docsUrl: "https://geminicli.com",
		description: "Google's open-source terminal AI coding agent powered by Gemini models.",
		envVars: { GEMINI_CLI: "*" },
	},
	"github-copilot": {
		prettyLabel: "GitHub Copilot",
		docsUrl: "https://docs.github.com/copilot",
		description: "GitHub's AI coding assistant.",
		envVars: { COPILOT_MODEL: "*", COPILOT_ALLOW_ALL: "*", COPILOT_GITHUB_TOKEN: "*" },
	},
	goose: {
		prettyLabel: "Goose",
		repoUrl: "https://github.com/aaif-goose/goose",
		docsUrl: "https://goose-docs.ai/",
		description: "Open-source, extensible AI agent, originally from Block and now part of the Agentic AI Foundation.",
		envVars: { GOOSE_TERMINAL: "*" },
	},
	"hermes-agent": {
		prettyLabel: "Hermes Agent",
		repoUrl: "https://github.com/NousResearch/hermes-agent",
		docsUrl: "https://hermes-agent.nousresearch.com/docs",
		description: "Nous Research's self-improving, multi-provider terminal AI agent.",
		envVars: { HERMES_SESSION_ID: "*" },
	},
	hi: {
		prettyLabel: "hi",
		repoUrl: "https://github.com/PipeNetwork/hi",
		docsUrl: "https://github.com/PipeNetwork/hi#readme",
		description: "Rust terminal coding agent with verification-in-the-loop.",
	},
	"kilo-code": {
		prettyLabel: "Kilo Code",
		repoUrl: "https://github.com/Kilo-Org/kilocode",
		docsUrl: "https://kilocode.ai/docs",
		description: "Open-source agentic coding agent for VS Code, JetBrains, and the terminal.",
		envVars: { KILOCODE_FEATURE: "*" },
	},
	kiro: {
		prettyLabel: "Kiro",
		docsUrl: "https://kiro.dev",
		description: "AWS's agentic IDE for spec-driven AI software development.",
		envVars: { AGENT_CONTEXT_OUT: "*" },
	},
	omega: {
		prettyLabel: "OMega",
		repoUrl: "https://github.com/code10/OMega",
		docsUrl: "https://github.com/code10/OMega#readme",
		description: "Local-first AI agent harness with zero-port model execution, multi-model routing, and sandboxed tools.",
		envVars: { OM_PROVIDER: "*", OM_WORKSPACE_DIR: "*" },
	},
	openclaw: {
		prettyLabel: "OpenClaw",
		repoUrl: "https://github.com/openclaw/openclaw",
		docsUrl: "https://openclaw.ai",
		description: "Open-source, self-hosted personal AI assistant that runs on your own devices.",
		envVars: { OPENCLAW_SHELL: "*" },
	},
	"sandbase-harness": {
		prettyLabel: "SandBase Harness",
		repoUrl: "https://github.com/sandbaseai/sandbase-harness",
		docsUrl: "https://github.com/sandbaseai/sandbase-harness/blob/main/docs/installation.md",
		description: "Local-first, self-hosted runtime for persistent AI agent sessions and MCP tools.",
	},
	opencode: {
		prettyLabel: "opencode",
		repoUrl: "https://github.com/anomalyco/opencode",
		docsUrl: "https://opencode.ai",
		description: "Open-source AI coding agent built for the terminal.",
		envVars: { OPENCODE_CLIENT: "*" },
	},
	pi: {
		prettyLabel: "Pi",
		repoUrl: "https://github.com/earendil-works/pi",
		docsUrl: "https://pi.dev",
		description: "Minimal, self-extensible terminal coding agent with a unified multi-provider LLM API.",
		envVars: { PI_CODING_AGENT: "*" },
	},
	replit: {
		prettyLabel: "Replit",
		docsUrl: "https://replit.com",
		description: "Cloud development environment with an AI coding agent.",
		envVars: { REPL_ID: "*" },
	},
	trae: {
		prettyLabel: "Trae",
		docsUrl: "https://trae.ai",
		description: "AI-powered IDE from ByteDance.",
		envVars: { TRAE_AI_SHELL_ID: "*" },
	},
	vtcode: {
		prettyLabel: "VTCode",
		repoUrl: "https://github.com/vinhnx/VTCode",
		description: "Rust coding agent with multi-provider LLM support, OS-native sandboxing, and extensible skills",
		envVars: {
			VTCODE: "1",
		},
	},
	zed: {
		prettyLabel: "Zed",
		repoUrl: "https://github.com/zed-industries/zed",
		docsUrl: "https://zed.dev",
		description: "High-performance code editor with an integrated AI agent panel and terminal.",
		envVars: { ZED_TERM: "*" },
	},
	workbuddy: {
		prettyLabel: "WorkBuddy",
		description:
			"Tencent's AI workspace that plans workflows, uses tools, and creates finished documents, spreadsheets, presentations, and other work.",
		envVars: { WORKBUDDY_APPLICATION_NAME: "*", WORKBUDDY_APP_NAME: "*" },
	},
	"grok-bot": {
		prettyLabel: "Grok Bot",
		description:
			"AI teammates that retain context and complete tasks across apps and websites on a persistent cloud computer.",
		envVars: { SAND_AGENT: "*" },
	},
	qwenwork: {
		prettyLabel: "QwenWork",
		description:
			"Alibaba's AI office platform for completing tasks and delivering documents, spreadsheets, presentations, websites, and other work products.",
		envVars: { QODER_WORK_INTEGRATION_PRODUCT: "*" },
	},
	cue: {
		prettyLabel: "Cue",
		description:
			"Manus’s personal agent app, where agents have their own identities, tools and permissions and can collaborate on tasks.",
		envVars: { MANUS_LONG_DESKTOP_WORKER: "*", MANUS_OPERATOR_PLATFORM: "*" },
	},
	muse: {
		prettyLabel: "Muse",
		description:
			"Meta’s personal AI agent that handles tasks and projects across everyday apps and turns long-term goals into action plans.",
		envVars: { JARVIS_IS_ASSIGNED: "*", JARVIS_TOOL_CALL_ID: "*" },
	},
	manus: {
		prettyLabel: "Manus",
		description:
			"General-purpose AI agent for automating workflows, conducting research and turning instructions into completed work.",
		envVars: { MANUS_ADDON_RUNTIME_SPEC_PATH: "*", MANUS_ADDON_RUNTIME_SPECS_REVISION: "*" },
	},
	"doubao-work": {
		prettyLabel: "Doubao Work",
		description:
			"AI work platform for individuals and teams that executes tasks and creates documents, spreadsheets, presentations and applications with Feishu integration.",
		envVars: { DOUBAO_OFFICE_AGENT_NAME: "*" },
	},
	kimi: {
		prettyLabel: "Kimi Code",
		description: "Kimi Code CLI  —  The Starting Point for Next-Gen Agents",
		envVars: { KIMI_PLUGIN_ROOT: "*" },
	},
	"grok-build": {
		prettyLabel: "Grok Build",
		description: "SpaceXAI's coding agent harness and TUI. Fullscreen, mouse interactive, extensible.",
		envVars: { GROK_AGENT: "1", GROK_PLUGIN_ROOT: "*", GROK_PLUGIN_DATA: "*" },
	},
	"qwen-code": {
		prettyLabel: "Qwen Code",
		description: "An open-source AI coding agent that lives in your terminal.",
		envVars: { QWEN_CODE: "*" },
	},
	"roo-code": {
		prettyLabel: "Roo Code",
		description: "Roo Code gives you a whole dev team of AI agents in your code editor.",
		envVars: { ROO_ACTIVE: "*", ROO_CLI_RUNTIME: "*" },
	},
	junie: {
		prettyLabel: "Junie",
		description:
			"An AI coding agent by JetBrains that ships code from your terminal, IDE, or CI/CD pipeline - powered by any LLM you choose",
		envVars: { JUNIE_SHIM_PATH: "*" },
	},
	devin: {
		prettyLabel: "Devin",
		docsUrl: "https://devin.ai",
		description: "Autonomous AI software engineer from Cognition.",
		envVars: { DEVIN_DIR: "*", DEVIN_DISABLE_HISTEXPAND: "*" },
	},
	instinct: {
		prettyLabel: "Instinct",
		description:
			"Personal assistant that understands your work and priorities, accepts texts or calls, and uses phones and computers to complete tasks.",
		envVars: {
			INSTINCT_OUTER_TOOL_USE_ID: "*",
			INSTINCT_OUTER_TOOL_USE_STARTED_AT: "*",
			INSTINCT_OUTER_TOOL_USE_TIMEOUT_SECONDS: "*",
		},
	},
	lingguang: {
		prettyLabel: "Lingguang",
		description:
			"Ant Group’s multimodal personal AI agent that identifies needs and manages tasks over time with user authorization.",
		envVars: { EXEC_FROM: "*" },
	},
	"cursor-cli": {
		// Kept near the bottom (and before `cursor`): when another agent runs inside the Cursor editor's terminal,
		// its child processes inherit `CURSOR_TRACE_ID`, so `cursor` must stay a low-priority fallback and lose to
		// the agent's own marker. `cursor-cli` is the more specific Cursor signal (`CURSOR_AGENT`), so it comes first.
		prettyLabel: "Cursor CLI",
		docsUrl: "https://cursor.com/docs/cli/overview",
		description: "Cursor's coding agent for the command line.",
		envVars: { CURSOR_AGENT: "*" },
	},
	"deepseek-harness": {
		prettyLabel: "DeepSeek Harness",
		repoUrl: "https://github.com/deepseek-ai/deepseek-harness",
		description: "DeepSeek Harness: Everything is a Plugin.",
		envVars: { DSH_SHELL: "*" },
	},
	cursor: {
		prettyLabel: "Cursor",
		docsUrl: "https://cursor.com",
		description: "AI-powered code editor.",
		envVars: { CURSOR_TRACE_ID: "*" },
	},
} satisfies Record<string, AgentHarness>;

/// List of the agent harnesses known to the Hub
export type AgentHarnessKey = keyof typeof AGENT_HARNESSES;
