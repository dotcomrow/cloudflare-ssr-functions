import {
  asBearerAuthorization,
  asNonEmptyString,
  asPositiveInteger,
  isRecord,
  type JsonRecord,
  type RuntimeEnv,
} from "./contracts";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
const TOKEN_EARLY_REFRESH_SECONDS = 30;

let cachedToken: { token: string; expiresAt: number } | undefined;
let inFlightToken: Promise<string> | undefined;

function sanitizeUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "invalid-url";
  }
}

async function readBoundedJson(
  response: Response,
  maximumBytes: number,
): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    await response.body?.cancel();
    throw new Error("response_too_large");
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maximumBytes) {
    throw new Error("response_too_large");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("invalid_json_response");
  }
}

async function fetchServiceToken(env: RuntimeEnv, fetcher: typeof fetch): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && now < cachedToken.expiresAt - TOKEN_EARLY_REFRESH_SECONDS) {
    return cachedToken.token;
  }
  if (inFlightToken) {
    return inFlightToken;
  }

  const tokenUrl = asNonEmptyString(env.AUTH_TOKEN_URL);
  const clientId = asNonEmptyString(env.AUTH_CLIENT_ID);
  const clientSecret = asNonEmptyString(env.AUTH_CLIENT_SECRET);
  const audience = asNonEmptyString(env.AUTH_AUDIENCE);
  if (!tokenUrl || !clientId || !clientSecret || !audience) {
    throw new Error("service_auth_unconfigured");
  }

  inFlightToken = (async () => {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      audience,
    });
    const scope = asNonEmptyString(env.AUTH_SCOPE);
    if (scope) {
      body.set("scope", scope);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const response = await fetcher(tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body,
        redirect: "error",
        signal: controller.signal,
      });
      const payload = await readBoundedJson(response, 65_536);
      if (!response.ok || !isRecord(payload)) {
        throw new Error(`service_auth_failed:${response.status}`);
      }
      const token = asNonEmptyString(payload.access_token);
      const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : 60;
      if (!token || !Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new Error("service_auth_invalid_response");
      }
      cachedToken = {
        token,
        expiresAt: Math.floor(Date.now() / 1000) + Math.max(1, Math.floor(expiresIn)),
      };
      return token;
    } catch (error) {
      console.error("ssr_function_service_auth_failed", {
        target: sanitizeUrl(tokenUrl),
        code: error instanceof Error ? error.message.split(":")[0] : "unknown",
      });
      throw error;
    } finally {
      clearTimeout(timeout);
      inFlightToken = undefined;
    }
  })();

  return inFlightToken;
}

export type GraphQLRequestOptions = {
  authorization?: string;
  browserSubscriptionProof?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
};

export async function executeGraphQL(
  env: RuntimeEnv,
  fetcher: typeof fetch,
  query: string,
  variables: JsonRecord,
  options: GraphQLRequestOptions = {},
): Promise<JsonRecord> {
  if (!env.GRAPHQL) {
    throw new Error("graphql_binding_unavailable");
  }
  const timeoutMs = asPositiveInteger(
    options.timeoutMs ?? env.FUNCTION_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
    30_000,
  );
  const maximumBytes = asPositiveInteger(
    options.maxResponseBytes ?? env.FUNCTION_MAX_RESPONSE_BYTES,
    DEFAULT_MAX_RESPONSE_BYTES,
    10_485_760,
  );
  const suppliedAuthorization = asBearerAuthorization(options.authorization);
  const authorization = suppliedAuthorization
    ?? `Bearer ${await fetchServiceToken(env, fetcher)}`;
  const browserSubscriptionProof = asNonEmptyString(options.browserSubscriptionProof);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await env.GRAPHQL.fetch("https://graphql.internal/graphql", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization,
        "cache-control": "no-cache, no-store, max-age=0",
        ...(browserSubscriptionProof
          ? { "X-Suncoast-Browser-Subscription-Proof": browserSubscriptionProof }
          : {}),
      },
      body: JSON.stringify({ query, variables }),
      redirect: "error",
      signal: controller.signal,
    });
    const payload = await readBoundedJson(response, maximumBytes);
    if (!response.ok || !isRecord(payload)) {
      throw new Error(`graphql_request_failed:${response.status}`);
    }
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      throw new Error("graphql_response_errors");
    }
    if (!isRecord(payload.data)) {
      throw new Error("graphql_response_missing_data");
    }
    return payload.data;
  } finally {
    clearTimeout(timeout);
  }
}

export function resetGraphQLTokenCacheForTests(): void {
  cachedToken = undefined;
  inFlightToken = undefined;
}
