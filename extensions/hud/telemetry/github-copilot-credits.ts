export const GITHUB_COPILOT_PROVIDER_ID = "github-copilot";
const PUBLIC_GITHUB_API_BASE_URL = "https://api.github.com";
const GITHUB_COPILOT_USAGE_PATH = "/copilot_internal/user";
const MAX_RESPONSE_BODY_BYTES = 64 * 1024;

// The Copilot editor client identity: the internal user endpoint answers
// differently (or not at all) without these headers.
const COPILOT_CLIENT_HEADERS = {
	Accept: "application/json",
	"User-Agent": "GitHubCopilotChat/0.35.0",
	"Editor-Version": "vscode/1.107.0",
	"Editor-Plugin-Version": "copilot-chat/0.35.0",
	"Copilot-Integration-Id": "vscode-chat",
	"X-GitHub-Api-Version": "2025-05-01",
} as const;

export type GitHubCopilotModel = { provider: string };

export type GitHubCopilotCredits = {
	plan?: string;
	sku?: string;
	unlimited: boolean;
	tokenBasedBilling: boolean;
	creditsUsed?: number;
	entitlement?: number;
	remaining?: number;
	percentRemaining?: number;
	resetDate?: string;
};

export type GitHubCopilotAuth = { token: string; enterpriseUrl?: string };

type QueryGitHubCopilotCreditsOptions = {
	token?: string;
	enterpriseUrl?: string;
	fetchImpl?: typeof fetch;
	timeoutMs: number;
	signal?: AbortSignal;
};

export function isGitHubCopilotModel(
	model: Pick<GitHubCopilotModel, "provider"> | undefined,
): boolean {
	return model?.provider === GITHUB_COPILOT_PROVIDER_ID;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

/**
 * Resolve the GitHub account token and optional Enterprise host from the
 * credential Pi stores for the github-copilot provider. The short-lived
 * `access` field is a Copilot proxy token; `refresh` is the GitHub token the
 * internal user endpoint expects, so prefer it.
 */
export function resolveGitHubCopilotAuth(credential: unknown): GitHubCopilotAuth | undefined {
	if (!isRecord(credential)) return undefined;
	const enterpriseUrl = readString(credential.enterpriseUrl);
	const candidates =
		credential.type === "api_key"
			? [credential.key]
			: [credential.refresh, credential.access, credential.key];
	const token = candidates.map(readString).find((value) => value !== undefined);
	if (!token) return undefined;
	return enterpriseUrl ? { token, enterpriseUrl } : { token };
}

/** The GitHub REST API host for a Copilot login: public GitHub or its Enterprise host. */
export function githubApiBaseUrlFor(enterpriseUrl: string | undefined): string {
	const raw = enterpriseUrl?.trim();
	if (!raw) return PUBLIC_GITHUB_API_BASE_URL;

	let hostname: string;
	try {
		const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
		if (url.protocol !== "https:") throw new Error("unsupported protocol");
		hostname = url.hostname.toLowerCase();
	} catch {
		throw new Error("GitHub Copilot credential has an invalid enterprise URL.");
	}
	if (!hostname) {
		throw new Error("GitHub Copilot credential has an invalid enterprise URL.");
	}
	if (hostname === "github.com" || hostname === "api.github.com") {
		return PUBLIC_GITHUB_API_BASE_URL;
	}
	return `https://${hostname.startsWith("api.") ? hostname : `api.${hostname}`}`;
}

function parseQuotaSnapshot(
	snapshot: Record<string, unknown>,
	accountBilling: boolean | undefined,
	plan: string | undefined,
	sku: string | undefined,
	resetDate: string | undefined,
): GitHubCopilotCredits | undefined {
	const unlimited = snapshot.unlimited === true;
	const tokenBasedBilling = readBoolean(snapshot.token_based_billing) ?? accountBilling ?? false;
	const entitlementRaw = readNumber(snapshot.entitlement);
	const remainingRaw = readNumber(snapshot.remaining);
	const creditsRaw = readNumber(snapshot.credits_used);
	const percentRaw = readNumber(snapshot.percent_remaining);

	const entitlement =
		entitlementRaw !== undefined && entitlementRaw > 0 ? entitlementRaw : undefined;
	const remaining = remainingRaw;
	const computedUsed =
		entitlement !== undefined && remaining !== undefined
			? Math.max(0, entitlement - remaining)
			: undefined;

	let creditsUsed = creditsRaw;
	// Legacy request-billed snapshots report credits_used as 0 while the
	// consumed amount lives in entitlement - remaining.
	if (creditsUsed === undefined || (!tokenBasedBilling && creditsUsed === 0)) {
		creditsUsed = computedUsed ?? creditsUsed;
	}

	if (
		!unlimited &&
		creditsUsed === undefined &&
		entitlement === undefined &&
		remaining === undefined
	) {
		return undefined;
	}

	return {
		...(plan ? { plan } : {}),
		...(sku ? { sku } : {}),
		unlimited,
		tokenBasedBilling,
		...(creditsUsed !== undefined ? { creditsUsed } : {}),
		...(entitlement !== undefined ? { entitlement } : {}),
		...(remaining !== undefined ? { remaining } : {}),
		...(percentRaw !== undefined ? { percentRemaining: Math.min(100, percentRaw) } : {}),
		...(resetDate ? { resetDate } : {}),
	};
}

function parseLimitedQuotas(
	payload: Record<string, unknown>,
	accountBilling: boolean | undefined,
	plan: string | undefined,
	sku: string | undefined,
	resetDate: string | undefined,
): GitHubCopilotCredits | undefined {
	const limited = isRecord(payload.limited_user_quotas) ? payload.limited_user_quotas : undefined;
	const monthly = isRecord(payload.monthly_quotas) ? payload.monthly_quotas : undefined;
	if (!limited && !monthly) return undefined;

	const keys = [...new Set([...Object.keys(monthly ?? {}), ...Object.keys(limited ?? {})])];
	const key = keys.includes("premium_interactions") ? "premium_interactions" : keys[0];
	if (!key) return undefined;

	const monthlyValue = readNumber(monthly?.[key]);
	const remainingValue = readNumber(limited?.[key]);
	const entitlement = monthlyValue !== undefined && monthlyValue > 0 ? monthlyValue : undefined;
	if (entitlement === undefined && remainingValue === undefined) return undefined;
	const creditsUsed =
		entitlement !== undefined && remainingValue !== undefined
			? Math.max(0, entitlement - remainingValue)
			: undefined;
	const reset =
		resetDate ??
		readString(payload.limited_user_reset_date) ??
		readString(payload.quota_reset_date_utc) ??
		readString(payload.quota_reset_date);

	return {
		...(plan ? { plan } : {}),
		...(sku ? { sku } : {}),
		unlimited: false,
		tokenBasedBilling: accountBilling ?? false,
		...(creditsUsed !== undefined ? { creditsUsed } : {}),
		...(entitlement !== undefined ? { entitlement } : {}),
		...(remainingValue !== undefined ? { remaining: remainingValue } : {}),
		...(reset ? { resetDate: reset } : {}),
	};
}

export function parseGitHubCopilotCredits(payload: unknown): GitHubCopilotCredits {
	if (!isRecord(payload)) {
		throw new Error("GitHub Copilot usage response was not an object.");
	}

	const plan = readString(payload.copilot_plan);
	const sku = readString(payload.access_type_sku);
	const accountBilling = readBoolean(payload.token_based_billing);
	const resetDate =
		readString(payload.quota_reset_date_utc) ?? readString(payload.quota_reset_date);

	const snapshots = isRecord(payload.quota_snapshots) ? payload.quota_snapshots : undefined;
	if (snapshots) {
		const entries = Object.values(snapshots);
		const preferred = isRecord(snapshots.premium_interactions)
			? snapshots.premium_interactions
			: (entries.find(
					(entry) =>
						isRecord(entry) &&
						(entry.credits_used !== undefined || entry.token_based_billing === true),
				) ?? entries.find(isRecord));
		if (isRecord(preferred)) {
			const credits = parseQuotaSnapshot(preferred, accountBilling, plan, sku, resetDate);
			if (credits) return credits;
		}
	}

	const limited = parseLimitedQuotas(payload, accountBilling, plan, sku, resetDate);
	if (limited) return limited;
	throw new Error("GitHub Copilot usage response did not contain quota_snapshots.");
}

function trimTrailingZero(text: string): string {
	return text.endsWith(".0") ? text.slice(0, -2) : text;
}

export function formatCreditAmount(value: number): string {
	if (!Number.isFinite(value) || value < 0) return "0";
	if (value >= 1_000_000) return `${trimTrailingZero((value / 1_000_000).toFixed(1))}M`;
	if (value >= 10_000) return `${trimTrailingZero((value / 1_000).toFixed(1))}k`;
	return Number.isInteger(value) ? String(value) : trimTrailingZero(value.toFixed(1));
}

/** Render the GitHub Copilot AI-credit usage for the Usage row. */
export function formatGitHubCopilotCredits(credits: GitHubCopilotCredits): string {
	if (credits.unlimited) {
		return credits.creditsUsed !== undefined
			? `github ${formatCreditAmount(credits.creditsUsed)} credits`
			: "github unlimited";
	}
	if (credits.entitlement !== undefined) {
		const used =
			credits.creditsUsed ??
			(credits.remaining !== undefined
				? Math.max(0, credits.entitlement - credits.remaining)
				: undefined);
		return used !== undefined
			? `github ${formatCreditAmount(used)}/${formatCreditAmount(credits.entitlement)} credits`
			: `github ${formatCreditAmount(credits.entitlement)} credits`;
	}
	if (credits.creditsUsed !== undefined) {
		return `github ${formatCreditAmount(credits.creditsUsed)} credits`;
	}
	if (credits.remaining !== undefined) {
		return `github ${formatCreditAmount(credits.remaining)} credits left`;
	}
	return "github unlimited";
}

export async function queryGitHubCopilotCredits({
	token,
	enterpriseUrl,
	fetchImpl = fetch,
	timeoutMs,
	signal,
}: QueryGitHubCopilotCreditsOptions): Promise<GitHubCopilotCredits> {
	if (!token?.trim()) {
		throw new Error(
			"No GitHub Copilot account credential is available. Use a GitHub Copilot model or run /login for GitHub Copilot.",
		);
	}

	const url = `${githubApiBaseUrlFor(enterpriseUrl)}${GITHUB_COPILOT_USAGE_PATH}`;
	const controller = new AbortController();
	const abortFromExternal = () => controller.abort();
	if (signal?.aborted) controller.abort();
	else signal?.addEventListener("abort", abortFromExternal, { once: true });
	const timeout = setTimeout(() => controller.abort(), timeoutMs);

	try {
		const response = await fetchImpl(url, {
			method: "GET",
			headers: {
				...COPILOT_CLIENT_HEADERS,
				Authorization: `Bearer ${token.trim()}`,
			},
			redirect: "error",
			signal: controller.signal,
		});
		if (!response.ok) {
			throw new Error(`GitHub Copilot usage endpoint returned HTTP ${response.status}.`);
		}

		const text = await response.text();
		if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BODY_BYTES) {
			throw new Error("GitHub Copilot usage response exceeded the size limit.");
		}
		let payload: unknown;
		try {
			payload = JSON.parse(text) as unknown;
		} catch {
			throw new Error("GitHub Copilot usage response was not valid JSON.");
		}
		return parseGitHubCopilotCredits(payload);
	} catch (error) {
		if (controller.signal.aborted) {
			throw new Error(
				signal?.aborted
					? "GitHub Copilot usage query was cancelled."
					: `Timed out after ${Math.round(timeoutMs / 1000)}s while fetching GitHub Copilot usage.`,
			);
		}
		throw error;
	} finally {
		clearTimeout(timeout);
		signal?.removeEventListener("abort", abortFromExternal);
	}
}
