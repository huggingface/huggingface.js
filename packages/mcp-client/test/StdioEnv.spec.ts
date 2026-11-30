/* eslint-disable @typescript-eslint/consistent-type-imports */
import { describe, expect, it, vi } from "vitest";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpClient } from "../src";

const transportParams: { env?: Record<string, string> }[] = [];

vi.mock("@modelcontextprotocol/sdk/client/stdio.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("@modelcontextprotocol/sdk/client/stdio.js")>();
	class StdioClientTransport {
		constructor(params: { env?: Record<string, string> }) {
			transportParams.push(params);
		}
		async start() {
			throw new Error("not started in tests");
		}
		async close() {}
	}
	return { ...original, StdioClientTransport };
});

describe("McpClient stdio env", () => {
	it("keeps the default environment (e.g. APPDATA on Windows) when starting a stdio server", async () => {
		const client = new McpClient({ provider: "auto", model: "dummy", apiKey: "dummy" });

		await expect(client.addMcpServer({ command: "node", env: { MY_VAR: "1" } })).rejects.toThrow();
		await expect(
			client.addMcpServer({ type: "stdio", config: { command: "node", env: { MY_VAR: "1" } } }),
		).rejects.toThrow();

		expect(transportParams).toHaveLength(2);
		for (const params of transportParams) {
			expect(params.env).toMatchObject(getDefaultEnvironment());
			expect(params.env).toMatchObject({ MY_VAR: "1", PATH: process.env.PATH ?? "" });
		}
	});
});
