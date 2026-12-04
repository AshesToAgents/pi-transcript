import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

import { getNamingInterval, getMaxWindow, SETTINGS_KEY_INTERVAL, SETTINGS_KEY_MAX_WINDOW, isRenameTurn, lastScheduledTurn } from "./session-namer.js";

describe("session-namer settings", () => {
	let tmpDir: string;
	let originalHome: string | undefined;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-namer-test-"));
		originalHome = process.env.HOME;
		process.env.HOME = tmpDir;
		fs.mkdirSync(path.join(tmpDir, ".pi", "agent"), { recursive: true });
	});

	afterEach(() => {
		process.env.HOME = originalHome;
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("returns defaults when no settings file exists", () => {
		expect(getNamingInterval()).toBe(4);
		expect(getMaxWindow()).toBe(12);
	});

	it("returns configured values from settings", () => {
		const settingsPath = path.join(tmpDir, ".pi", "agent", "settings.json");
		fs.writeFileSync(settingsPath, JSON.stringify({
			[SETTINGS_KEY_INTERVAL]: 6,
			[SETTINGS_KEY_MAX_WINDOW]: 16,
		}));
		expect(getNamingInterval()).toBe(6);
		expect(getMaxWindow()).toBe(16);
	});

	it("returns defaults for invalid values", () => {
		const settingsPath = path.join(tmpDir, ".pi", "agent", "settings.json");
		fs.writeFileSync(settingsPath, JSON.stringify({
			[SETTINGS_KEY_INTERVAL]: 0,
			[SETTINGS_KEY_MAX_WINDOW]: -1,
		}));
		expect(getNamingInterval()).toBe(4);
		expect(getMaxWindow()).toBe(12);
	});
});

describe("isRenameTurn (backoff schedule)", () => {
	it("returns false before first threshold", () => {
		expect(isRenameTurn(3, 4, 12)).toBe(false);
	});

	it("returns true at first threshold (turn 4)", () => {
		expect(isRenameTurn(4, 4, 12)).toBe(true);
	});

	it("returns false between thresholds", () => {
		expect(isRenameTurn(5, 4, 12)).toBe(false);
		expect(isRenameTurn(6, 4, 12)).toBe(false);
		expect(isRenameTurn(9, 4, 12)).toBe(false);
		expect(isRenameTurn(10, 4, 12)).toBe(true);
		expect(isRenameTurn(11, 4, 12)).toBe(false);
	});

	it("increments gap by 2 each time, capped at maxWindow", () => {
		expect(isRenameTurn(4, 4, 12)).toBe(true);   // gap=4
		expect(isRenameTurn(10, 4, 12)).toBe(true);  // gap=6
		expect(isRenameTurn(18, 4, 12)).toBe(true);  // gap=8
		expect(isRenameTurn(28, 4, 12)).toBe(true);  // gap=10
		expect(isRenameTurn(40, 4, 12)).toBe(true);  // gap=12 (capped)
		expect(isRenameTurn(52, 4, 12)).toBe(true);  // gap=12 (capped)
	});

	it("respects custom maxWindow", () => {
		expect(isRenameTurn(4, 4, 8)).toBe(true);
		expect(isRenameTurn(10, 4, 8)).toBe(true);   // gap=6
		expect(isRenameTurn(18, 4, 8)).toBe(true);   // gap=8 (capped)
		expect(isRenameTurn(26, 4, 8)).toBe(true);   // gap=8 (capped)
	});

	it("works with custom interval", () => {
		expect(isRenameTurn(3, 3, 10)).toBe(true);   // gap=3
		expect(isRenameTurn(8, 3, 10)).toBe(true);   // gap=5
		expect(isRenameTurn(15, 3, 10)).toBe(true);  // gap=7
		expect(isRenameTurn(24, 3, 10)).toBe(true);  // gap=9
		expect(isRenameTurn(34, 3, 10)).toBe(true);  // gap=10 (capped)
	});
});

import { buildIncrementalPrompt, buildInitialPrompt, generateSessionName, SETTINGS_KEY } from "./session-namer.js";

describe("lastScheduledTurn", () => {
	it("returns 0 when turn count is below first threshold", () => {
		expect(lastScheduledTurn(3, 4, 12)).toBe(0);
	});

	it("returns first threshold when at it", () => {
		expect(lastScheduledTurn(4, 4, 12)).toBe(4);
	});

	it("returns last passed threshold", () => {
		expect(lastScheduledTurn(9, 4, 12)).toBe(4);
		expect(lastScheduledTurn(10, 4, 12)).toBe(10);
		expect(lastScheduledTurn(17, 4, 12)).toBe(10);
		expect(lastScheduledTurn(18, 4, 12)).toBe(18);
		expect(lastScheduledTurn(39, 4, 12)).toBe(28);
		expect(lastScheduledTurn(40, 4, 12)).toBe(40);
		expect(lastScheduledTurn(100, 4, 12)).toBe(100); // exactly on threshold
		expect(lastScheduledTurn(99, 4, 12)).toBe(88);   // between 88 and 100
	});
});

describe("buildInitialPrompt", () => {
	it("builds prompt from transcript messages only", () => {
		const messages = [
			{ label: "You", text: "Add DKIM validation" },
			{ label: "Assistant", text: "I'll implement that" },
		];
		const prompt = buildInitialPrompt(messages);
		expect(prompt).toContain("<conversation>");
		expect(prompt).toContain("You: Add DKIM validation");
		expect(prompt).toContain("Assistant: I'll implement that");
		expect(prompt).toContain("</conversation>");
	});
});

describe("buildIncrementalPrompt", () => {
	it("includes current name and recent messages", () => {
		const recentMessages = [
			{ label: "You", text: "Add tests for DNS lookup" },
			{ label: "Assistant", text: "Adding unit tests now" },
		];
		const prompt = buildIncrementalPrompt("DKIM validation implementation", recentMessages);
		expect(prompt).toContain('Current session name: "DKIM validation implementation"');
		expect(prompt).toContain("You: Add tests for DNS lookup");
		expect(prompt).toContain("Assistant: Adding unit tests now");
	});

	it("instructs model to treat current name as authoritative", () => {
		const prompt = buildIncrementalPrompt("Some name", []);
		expect(prompt).toContain("primary focus");
		expect(prompt).toContain("extend rather than replace");
	});
});

describe("generateSessionName", () => {
	let tmpDir: string;
	let originalHome: string | undefined;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-namer-test-"));
		originalHome = process.env.HOME;
		process.env.HOME = tmpDir;
		fs.mkdirSync(path.join(tmpDir, ".pi", "agent"), { recursive: true });
	});

	afterEach(() => {
		process.env.HOME = originalHome;
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	function writeSettings(model: string): void {
		fs.writeFileSync(
			path.join(tmpDir, ".pi", "agent", "settings.json"),
			JSON.stringify({ [SETTINGS_KEY]: model }),
		);
	}

	function fakeMessage(overrides: Record<string, unknown> = {}): any {
		return {
			role: "assistant",
			content: [{ type: "text", text: "Add DKIM validation to sender management" }],
			api: "anthropic-messages",
			provider: "zai",
			model: "glm-5.3-flash",
			usage: { input: 100, output: 20, cacheRead: 3, cacheWrite: 4 },
			stopReason: "stop",
			timestamp: Date.now(),
			...overrides,
		};
	}

	function fakeRegistry(responses: any[], model?: any) {
		const streamCalls: { model: any; context: any; options: any }[] = [];
		const findCalls: { provider: string; id: string }[] = [];
		return {
			streamCalls,
			findCalls,
			registry: {
				find(provider: string, id: string) {
				findCalls.push({ provider, id });
				return model ?? { provider, id, api: "pi-virtual" };
			},
				streamSimple(m: any, context: any, options?: any) {
				streamCalls.push({ model: m, context, options });
				const response = responses.length > 1 ? responses.shift() : responses[0];
				return { result: async () => response };
			},
			} as any,
		};
	}

	function fakeEvents() {
		const emitted: { event: string; data: any }[] = [];
		return { emitted, events: { emit: (event: string, data: any) => emitted.push({ event, data }) } };
	}

	it("streams the configured model through streamSimple", async () => {
		writeSettings("aliases/bla");
		const { registry, streamCalls, findCalls } = fakeRegistry([fakeMessage()]);
		const { events } = fakeEvents();

		const name = await generateSessionName("prompt", registry, events);

		expect(name).toBe("Add DKIM validation to sender management");
		expect(findCalls).toEqual([{ provider: "aliases", id: "bla" }]);
		expect(streamCalls).toHaveLength(1);
		expect(streamCalls[0].model.provider).toBe("aliases");
		expect(streamCalls[0].context.messages).toHaveLength(1);
		expect(streamCalls[0].context.messages[0].content[0].text).toBe("prompt");
	});

	it("forwards the session id so OpenCode requests carry x-opencode-session", async () => {
		writeSettings("aliases/bla");
		const { registry, streamCalls } = fakeRegistry([fakeMessage()]);
		const { events } = fakeEvents();

		await generateSessionName("prompt", registry, events, undefined, "session-123");

		expect(streamCalls[0].options?.sessionId).toBe("session-123");
	});

	it("emits model:usage with the physical model from the response", async () => {
		writeSettings("aliases/bla");
		const { registry } = fakeRegistry([
			fakeMessage({ provider: "zai", model: "glm-5.3-flash", usage: { input: 11, output: 7, cacheRead: 2, cacheWrite: 1 } }),
		]);
		const { emitted, events } = fakeEvents();

		await generateSessionName("prompt", registry, events);

		expect(emitted).toEqual([
			{
				event: "model:usage",
				data: { provider: "zai", model: "glm-5.3-flash", input: 11, output: 7, cacheRead: 2, cacheWrite: 1 },
			},
		]);
	});

	it("reports usage through onUsage with the physical model from the response", async () => {
		writeSettings("aliases/bla");
		const { registry } = fakeRegistry([
			fakeMessage({ usage: { input: 11, output: 7, cacheRead: 2, cacheWrite: 1 } }),
		]);
		const { events } = fakeEvents();
		const reported: any[] = [];

		await generateSessionName("prompt", registry, events, (r) => reported.push(r));

		expect(reported).toEqual([
			{ provider: "zai", model: "glm-5.3-flash", usage: { input: 11, output: 7, cacheRead: 2, cacheWrite: 1 } },
		]);
	});

	it("retries once on an empty response and reports both usages", async () => {
		writeSettings("zai/glm-5.3");
		const { registry } = fakeRegistry([
			fakeMessage({ content: [{ type: "thinking", thinking: "hm" }], usage: { input: 5, output: 0 } }),
			fakeMessage({ content: [{ type: "text", text: "  Fix turn counter off-by-one  " }], usage: { input: 9, output: 2 } }),
		]);
		const { emitted, events } = fakeEvents();

		const name = await generateSessionName("prompt", registry, events);

		expect(name).toBe("Fix turn counter off-by-one");
		expect(emitted.map((e) => e.data.input)).toEqual([5, 9]);
	});

	it("throws the response error message when the request fails", async () => {
		writeSettings("aliases/bla");
		const { registry } = fakeRegistry([
			fakeMessage({ stopReason: "error", errorMessage: "No API key found for \"zai\"" }),
		]);
		const { events } = fakeEvents();

		await expect(generateSessionName("prompt", registry, events)).rejects.toThrow(
			'No API key found for "zai"',
		);
	});

	it("throws when the configured model is not in the registry", async () => {
		writeSettings("aliases/missing");
		const missing = { find: () => undefined, streamSimple: () => ({ result: async () => fakeMessage() }) } as any;
		const { events } = fakeEvents();

		await expect(generateSessionName("prompt", missing, events)).rejects.toThrow("Model not found: aliases/missing");
	});

	it("throws when both attempts return no text", async () => {
		writeSettings("zai/glm-5.3");
		const { registry } = fakeRegistry([fakeMessage({ content: [] }), fakeMessage({ content: [] })]);
		const { events } = fakeEvents();

		await expect(generateSessionName("prompt", registry, events)).rejects.toThrow("Model returned empty response");
	});

	it("throws when no model is configured", async () => {
		const { registry } = fakeRegistry([fakeMessage()]);
		const { events } = fakeEvents();

		await expect(generateSessionName("prompt", registry, events)).rejects.toThrow(
			"No session namer model configured",
		);
	});
});
