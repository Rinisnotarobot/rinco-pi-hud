import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import {
	formatCreditAmount,
	formatGitHubCopilotCredits,
	githubApiBaseUrlFor,
	isGitHubCopilotModel,
	parseGitHubCopilotCredits,
	queryGitHubCopilotCredits,
	resolveGitHubCopilotAuth,
} from "../extensions/hud/telemetry/github-copilot-credits.ts";
import registerCodexUsage from "../extensions/hud/telemetry/codex-usage/index.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

async function waitFor(predicate: () => boolean, timeoutMs = 200): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("Timed out waiting for usage refresh");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

function businessPayload() {
	return {
		copilot_plan: "business",
		access_type_sku: "copilot_for_business_seat_quota",
		quota_reset_date: "2027-01-01",
		quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
		token_based_billing: true,
		quota_snapshots: {
			chat: { percent_remaining: 100, unlimited: true, credits_used: 0 },
			premium_interactions: {
				quota_id: "premium_interactions",
				percent_remaining: 100,
				quota_remaining: 0,
				unlimited: true,
				has_quota: true,
				token_based_billing: true,
				credits_used: 200419,
				remaining: 0,
				entitlement: 0,
			},
		},
	};
}

describe("GitHub Copilot credits", () => {
	it("recognizes only the github-copilot provider", () => {
		assert.equal(isGitHubCopilotModel({ provider: "github-copilot" }), true);
		assert.equal(isGitHubCopilotModel({ provider: "openai-codex" }), false);
		assert.equal(isGitHubCopilotModel({ provider: "token-switch" }), false);
		assert.equal(isGitHubCopilotModel(undefined), false);
	});

	it("parses unlimited seat credits from quota_snapshots", () => {
		const credits = parseGitHubCopilotCredits(businessPayload());

		assert.equal(credits.plan, "business");
		assert.equal(credits.sku, "copilot_for_business_seat_quota");
		assert.equal(credits.unlimited, true);
		assert.equal(credits.tokenBasedBilling, true);
		assert.equal(credits.creditsUsed, 200419);
		assert.equal(credits.resetDate, "2027-01-01T00:00:00.000Z");
		assert.equal(formatGitHubCopilotCredits(credits), "github 200.4k credits");
	});

	it("formats limited plans as used/entitlement credits", () => {
		const credits = parseGitHubCopilotCredits({
			copilot_plan: "individual",
			token_based_billing: true,
			quota_snapshots: {
				premium_interactions: {
					percent_remaining: 78.9,
					unlimited: false,
					token_based_billing: true,
					credits_used: 401,
					remaining: 1499,
					entitlement: 1900,
				},
			},
		});

		assert.equal(credits.unlimited, false);
		assert.equal(credits.creditsUsed, 401);
		assert.equal(credits.entitlement, 1900);
		assert.equal(credits.remaining, 1499);
		assert.equal(credits.percentRemaining, 78.9);
		assert.equal(formatGitHubCopilotCredits(credits), "github 401/1900 credits");
	});

	it("computes consumed credits for legacy request-billed snapshots", () => {
		const credits = parseGitHubCopilotCredits({
			token_based_billing: false,
			quota_snapshots: {
				premium_interactions: {
					percent_remaining: 66.7,
					unlimited: false,
					token_based_billing: false,
					credits_used: 0,
					remaining: 200,
					entitlement: 300,
				},
			},
		});

		assert.equal(credits.creditsUsed, 100);
		assert.equal(formatGitHubCopilotCredits(credits), "github 100/300 credits");
	});

	it("falls back to another snapshot that reports credits", () => {
		const credits = parseGitHubCopilotCredits({
			quota_snapshots: {
				chat: { unlimited: false, credits_used: 1234 },
			},
		});

		assert.equal(credits.creditsUsed, 1234);
		assert.equal(formatGitHubCopilotCredits(credits), "github 1234 credits");
	});

	it("falls back to free-plan monthly and limited quotas", () => {
		const credits = parseGitHubCopilotCredits({
			copilot_plan: "free",
			limited_user_reset_date: "2026-12-31",
			monthly_quotas: { premium_interactions: 50, chat: 100 },
			limited_user_quotas: { premium_interactions: 20, chat: 100 },
		});

		assert.equal(credits.creditsUsed, 30);
		assert.equal(credits.entitlement, 50);
		assert.equal(credits.remaining, 20);
		assert.equal(credits.resetDate, "2026-12-31");
		assert.equal(formatGitHubCopilotCredits(credits), "github 30/50 credits");
	});

	it("rejects malformed usage payloads", () => {
		assert.throws(() => parseGitHubCopilotCredits(null), /not an object/);
		assert.throws(() => parseGitHubCopilotCredits([]), /not an object/);
		assert.throws(() => parseGitHubCopilotCredits({}), /quota_snapshots/);
		assert.throws(() => parseGitHubCopilotCredits({ quota_snapshots: {} }), /quota_snapshots/);
		assert.throws(
			() =>
				parseGitHubCopilotCredits({
					quota_snapshots: { premium_interactions: { unlimited: false } },
				}),
			/quota_snapshots/,
		);
	});

	it("formats credit amounts compactly above ten thousand", () => {
		assert.equal(formatCreditAmount(42), "42");
		assert.equal(formatCreditAmount(1900), "1900");
		assert.equal(formatCreditAmount(9999), "9999");
		assert.equal(formatCreditAmount(10000), "10k");
		assert.equal(formatCreditAmount(200419), "200.4k");
		assert.equal(formatCreditAmount(1_250_000), "1.3M");
	});
});

describe("GitHub Copilot credential and endpoint resolution", () => {
	it("prefers the GitHub refresh token over the Copilot proxy token", () => {
		assert.deepEqual(
			resolveGitHubCopilotAuth({
				type: "oauth",
				refresh: "ghu_refresh",
				access: "tid=proxy;exp=123;proxy-ep=proxy.individual.githubcopilot.com",
				enterpriseUrl: "github.com",
			}),
			{ token: "ghu_refresh", enterpriseUrl: "github.com" },
		);
		assert.deepEqual(resolveGitHubCopilotAuth({ type: "oauth", access: "ghu_only_access" }), {
			token: "ghu_only_access",
		});
		assert.deepEqual(resolveGitHubCopilotAuth({ type: "api_key", key: "github_pat_test" }), {
			token: "github_pat_test",
		});
		assert.equal(resolveGitHubCopilotAuth({ type: "oauth", refresh: "  " }), undefined);
		assert.equal(resolveGitHubCopilotAuth(null), undefined);
	});

	it("resolves public and Enterprise API hosts", () => {
		assert.equal(githubApiBaseUrlFor(undefined), "https://api.github.com");
		assert.equal(githubApiBaseUrlFor("github.com"), "https://api.github.com");
		assert.equal(githubApiBaseUrlFor("api.github.com"), "https://api.github.com");
		assert.equal(githubApiBaseUrlFor("company.ghe.com"), "https://api.company.ghe.com");
		assert.equal(githubApiBaseUrlFor("api.company.ghe.com"), "https://api.company.ghe.com");
		assert.equal(
			githubApiBaseUrlFor("https://company.ghe.com/some/path"),
			"https://api.company.ghe.com",
		);
		assert.throws(() => githubApiBaseUrlFor("http://company.ghe.com"), /enterprise URL/);
		assert.throws(() => githubApiBaseUrlFor("not a valid host"), /enterprise URL/);
	});
});

describe("GitHub Copilot credits query", () => {
	it("queries the internal user endpoint with the GitHub token", async () => {
		const requestedUrls: string[] = [];
		let authorization = "";
		let userAgent = "";
		let redirect: RequestRedirect | undefined;
		const fetchImpl: typeof fetch = async (input, init) => {
			requestedUrls.push(String(input));
			const headers = new Headers(init?.headers);
			authorization = headers.get("Authorization") ?? "";
			userAgent = headers.get("User-Agent") ?? "";
			redirect = init?.redirect;
			return new Response(JSON.stringify(businessPayload()), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};

		const credits = await queryGitHubCopilotCredits({
			token: "ghu_test",
			enterpriseUrl: "github.com",
			fetchImpl,
			timeoutMs: 1000,
		});

		assert.deepEqual(requestedUrls, ["https://api.github.com/copilot_internal/user"]);
		assert.equal(authorization, "Bearer ghu_test");
		assert.equal(userAgent, "GitHubCopilotChat/0.35.0");
		assert.equal(redirect, "error");
		assert.equal(credits.creditsUsed, 200419);
		assert.equal(formatGitHubCopilotCredits(credits), "github 200.4k credits");
	});

	it("uses the Enterprise API host for Enterprise credentials", async () => {
		let requestedUrl = "";
		await queryGitHubCopilotCredits({
			token: "ghu_test",
			enterpriseUrl: "company.ghe.com",
			fetchImpl: async (input) => {
				requestedUrl = String(input);
				return new Response(JSON.stringify(businessPayload()), { status: 200 });
			},
			timeoutMs: 1000,
		});
		assert.equal(requestedUrl, "https://api.company.ghe.com/copilot_internal/user");
	});

	it("rejects unsuccessful, oversized, and invalid JSON responses", async () => {
		const responses = [
			new Response("", { status: 401 }),
			new Response("x".repeat(64 * 1024 + 1), { status: 200 }),
			new Response("not json", { status: 200 }),
			new Response(JSON.stringify({}), { status: 200 }),
		];
		for (const response of responses) {
			await assert.rejects(
				queryGitHubCopilotCredits({
					token: "ghu_test",
					fetchImpl: async () => response,
					timeoutMs: 1000,
				}),
				/GitHub Copilot/,
			);
		}
	});

	it("reports external cancellation without leaking credentials", async () => {
		const fetchImpl: typeof fetch = async (_input, init) => {
			assert.equal(init?.signal?.aborted, true);
			throw new Error("aborted");
		};

		await assert.rejects(
			queryGitHubCopilotCredits({
				token: "ghu_test",
				fetchImpl,
				timeoutMs: 1000,
				signal: AbortSignal.abort(),
			}),
			/was cancelled/,
		);
	});

	it("requires a GitHub Copilot credential", async () => {
		await assert.rejects(queryGitHubCopilotCredits({ timeoutMs: 1000 }), /credential/);
		await assert.rejects(queryGitHubCopilotCredits({ token: "  ", timeoutMs: 1000 }), /credential/);
	});
});

describe("GitHub Copilot usage statusline integration", () => {
	function setup(readCredential: () => unknown) {
		const handlers = new Map<string, Handler>();
		const commands = new Map<string, (args: string, ctx: unknown) => unknown>();
		const pi = {
			registerCommand(name: string, spec: { handler: (args: string, ctx: unknown) => unknown }) {
				commands.set(name, spec.handler);
			},
			on(event: string, handler: Handler) {
				handlers.set(event, handler);
			},
		};
		const statuses: Array<string | undefined> = [];
		registerCodexUsage(pi as never, (_ctx, value) => statuses.push(value), {
			readGitHubCopilotCredential: readCredential,
		});
		return { handlers, commands, statuses };
	}

	it("shows GitHub Copilot AI credits and refreshes them via /usage-refresh", async () => {
		const { handlers, commands, statuses } = setup(() => ({
			type: "oauth",
			refresh: "ghu_test",
			access: "tid=proxy",
			enterpriseUrl: "github.com",
		}));
		const model = { provider: "github-copilot", id: "gpt-6.3-astra", name: "GPT-6.3 Astra" };
		const notifications: string[] = [];
		const ctx = {
			model,
			hasUI: true,
			ui: { notify: (text: string) => notifications.push(text) },
		};
		const originalFetch = globalThis.fetch;
		const requestedUrls: string[] = [];
		const authorizations: string[] = [];
		globalThis.fetch = async (input, init) => {
			requestedUrls.push(String(input));
			authorizations.push(new Headers(init?.headers).get("Authorization") ?? "");
			return new Response(JSON.stringify(businessPayload()), { status: 200 });
		};

		let labelAfterRefresh: string | undefined;
		try {
			handlers.get("session_start")?.({}, ctx);
			await waitFor(() => statuses.at(-1) === "github 200.4k credits");

			await commands.get("usage-refresh")?.("", ctx);
			await waitFor(() => requestedUrls.length === 2);
			await waitFor(() => statuses.at(-1) === "github 200.4k credits");
			labelAfterRefresh = statuses.at(-1);
		} finally {
			handlers.get("session_shutdown")?.({}, ctx);
			globalThis.fetch = originalFetch;
		}

		assert.deepEqual(requestedUrls, [
			"https://api.github.com/copilot_internal/user",
			"https://api.github.com/copilot_internal/user",
		]);
		assert.deepEqual(authorizations, ["Bearer ghu_test", "Bearer ghu_test"]);
		assert.equal(labelAfterRefresh, "github 200.4k credits");
		assert.equal(statuses.includes("checking credits"), true);
		assert.equal(notifications.length, 0);
	});

	it("shows a credits error when no GitHub credential is stored", async () => {
		const { handlers, statuses } = setup(() => undefined);
		const model = { provider: "github-copilot", id: "gpt-6.3-astra", name: "GPT-6.3 Astra" };
		const ctx = { model };
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = async () => {
			fetchCalls += 1;
			return new Response("{}", { status: 200 });
		};
		try {
			handlers.get("session_start")?.({}, ctx);
			await waitFor(() => statuses.at(-1) === "credits error");
		} finally {
			handlers.get("session_shutdown")?.({}, ctx);
			globalThis.fetch = originalFetch;
		}
		assert.equal(fetchCalls, 0);
	});
});
