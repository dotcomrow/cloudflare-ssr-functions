export type JsonRecord = Record<string, unknown>;

export type ReleaseChannel = "preview" | "prod";

export type ResolveContext = {
  siteKey: string;
  releaseChannel: ReleaseChannel;
  now: string;
  page: JsonRecord;
  authorization?: string;
  browserSubscriptionProof?: string;
};

export type ResolveRequest = {
  version: 1;
  tokenKey: string;
  functionKind: string;
  handlerKey: string;
  functionConfig: JsonRecord;
  outputType?: string;
  context: ResolveContext;
};

export type ResolveSuccess = {
  ok: true;
  value?: unknown;
  isUndefined?: true;
};

export type ResolveFailure = {
  ok: false;
  error: string;
};

export type ResolveResponse = ResolveSuccess | ResolveFailure;

export type ServiceBindingFetcher = {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
};

export type RuntimeEnv = {
  ENVIRONMENT?: string;
  GRAPHQL?: ServiceBindingFetcher;
  AUTH_TOKEN_URL?: string;
  AUTH_SCOPE?: string;
  AUTH_AUDIENCE?: string;
  AUTH_CLIENT_ID?: string;
  AUTH_CLIENT_SECRET?: string;
  FUNCTION_TIMEOUT_MS?: string;
  FUNCTION_MAX_RESPONSE_BYTES?: string;
};

export type RuntimeDependencies = {
  fetch?: typeof fetch;
  now?: () => number;
};

export type HandlerContext = {
  request: ResolveRequest;
  env: RuntimeEnv;
  dependencies: RuntimeDependencies;
};

export type RuntimeHandler = (context: HandlerContext) => Promise<unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function asPositiveInteger(
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value)
      : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum
    ? parsed
    : fallback;
}

export function asBearerAuthorization(value: unknown): string | undefined {
  const candidate = asNonEmptyString(value);
  return candidate && /^Bearer\s+\S+$/i.test(candidate) ? candidate : undefined;
}
