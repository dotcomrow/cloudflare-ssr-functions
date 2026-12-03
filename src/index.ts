import {
  asNonEmptyString,
  isRecord,
  type JsonRecord,
  type ResolveRequest,
  type ResolveResponse,
  type RuntimeDependencies,
  type RuntimeEnv,
} from "./contracts";
import { registeredHandlers, resolveRegisteredFunction } from "./runtime";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const TOKEN_PATTERN = /^system\.[A-Za-z_][A-Za-z0-9_.-]{0,159}$/;
const SITE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

function json(payload: ResolveResponse | JsonRecord, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function parseResolveRequest(value: unknown): ResolveRequest | undefined {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.context)) return undefined;
  const tokenKey = asNonEmptyString(value.tokenKey);
  const functionKind = asNonEmptyString(value.functionKind)?.toLowerCase();
  const handlerKey = asNonEmptyString(value.handlerKey) ?? "";
  const siteKey = asNonEmptyString(value.context.siteKey);
  const releaseChannel = value.context.releaseChannel;
  const now = asNonEmptyString(value.context.now);
  if (
    !tokenKey
    || !TOKEN_PATTERN.test(tokenKey)
    || !functionKind
    || !["runtime", "builtin", "outbound"].includes(functionKind)
    || !siteKey
    || !SITE_PATTERN.test(siteKey)
    || (releaseChannel !== "preview" && releaseChannel !== "prod")
    || !now
    || !Number.isFinite(Date.parse(now))
    || !isRecord(value.functionConfig)
    || !isRecord(value.context.page)
  ) {
    return undefined;
  }
  const authorization = asNonEmptyString(value.context.authorization);
  const browserSubscriptionProof = asNonEmptyString(value.context.browserSubscriptionProof);
  if (
    browserSubscriptionProof
    && (
      browserSubscriptionProof.length < 40
      || browserSubscriptionProof.length > 2048
      || !/^[A-Za-z0-9_-]+$/.test(browserSubscriptionProof)
    )
  ) {
    return undefined;
  }
  return {
    version: 1,
    tokenKey,
    functionKind,
    handlerKey,
    functionConfig: value.functionConfig,
    ...(asNonEmptyString(value.outputType) ? { outputType: asNonEmptyString(value.outputType) } : {}),
    context: {
      siteKey,
      releaseChannel,
      now,
      page: value.context.page,
      ...(authorization ? { authorization } : {}),
      ...(browserSubscriptionProof ? { browserSubscriptionProof } : {}),
    },
  };
}

export function createRuntimeWorker(dependencies: RuntimeDependencies = {}) {
  return {
    async fetch(request: Request, env: RuntimeEnv): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        return json({ ok: true, service: "suncoast-ssr-functions", handlers: registeredHandlers.length });
      }
      if (request.method !== "POST" || url.pathname !== "/v1/resolve") {
        return json({ ok: false, error: "not_found" }, 404);
      }
      let raw: unknown;
      try {
        raw = await request.json();
      } catch {
        return json({ ok: false, error: "invalid_json" }, 400);
      }
      const parsed = parseResolveRequest(raw);
      if (!parsed) return json({ ok: false, error: "invalid_request" }, 400);
      const startedAt = Date.now();
      try {
        const value = await resolveRegisteredFunction({ request: parsed, env, dependencies });
        console.log("ssr_function_resolved", {
          tokenKey: parsed.tokenKey,
          functionKind: parsed.functionKind,
          handlerKey: parsed.handlerKey,
          siteKey: parsed.context.siteKey,
          releaseChannel: parsed.context.releaseChannel,
          durationMs: Date.now() - startedAt,
        });
        return value === undefined
          ? json({ ok: true, isUndefined: true })
          : json({ ok: true, value });
      } catch (error) {
        console.error("ssr_function_resolution_failed", {
          tokenKey: parsed.tokenKey,
          functionKind: parsed.functionKind,
          handlerKey: parsed.handlerKey,
          siteKey: parsed.context.siteKey,
          releaseChannel: parsed.context.releaseChannel,
          durationMs: Date.now() - startedAt,
          code: error instanceof Error ? error.message : "unknown",
        });
        return json({ ok: false, error: "function_resolution_failed" }, 422);
      }
    },
  };
}

export default createRuntimeWorker();
