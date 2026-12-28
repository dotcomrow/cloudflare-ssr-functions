import { requestChangelog, unavailableChangelogResult } from "./changelog";
import {
  asBearerAuthorization,
  asNonEmptyString,
  isRecord,
  type HandlerContext,
  type JsonRecord,
  type ResolveRequest,
  type RuntimeHandler,
} from "./contracts";
import { executeGraphQL } from "./graphql";
import { createMemberAppsHandler } from "./member-apps";

const CMS_UPDATES_ACTION = "gravitee_cms_content_resolver_api_list_cms_updates_updates_get";
const CMS_PRODUCTS_ACTION = "gravitee_cms_content_resolver_api_list_cms_products_products_get";
const NOTIFICATION_ENROLLMENT_ACTION = "gravitee_platform_notification_api_resolvebrowsersubscription";
const PUBLIC_STATUS_ACTION = "gravitee_runtime_status_api_hasurafetchruntimestatus";
const CMS_UPDATES_PAGE_SIZE = 5;
const CMS_UPDATES_DEFAULT_LIMIT = CMS_UPDATES_PAGE_SIZE;
const CMS_UPDATES_MAX_CONFIGURED_LIMIT = 100;
const CMS_UPDATES_MAX_OFFSET = 100_000;
const CMS_PRODUCTS_DEFAULT_LIMIT = 12;
const CMS_PRODUCTS_MAX_LIMIT = 50;

const CMS_UPDATES_MUTATION = `
  mutation SearchCmsUpdates($input: json) {
    ${CMS_UPDATES_ACTION}(input: $input)
  }
`;

const CMS_PRODUCTS_MUTATION = `
  mutation ListCmsProducts($input: json) {
    ${CMS_PRODUCTS_ACTION}(input: $input)
  }
`;

const NOTIFICATION_ENROLLMENT_MUTATION = `
  mutation ResolveNotificationEnrollment($input: json!) {
    ${NOTIFICATION_ENROLLMENT_ACTION}(input: $input)
  }
`;

const PUBLIC_STATUS_MUTATION = `
  mutation ResolvePublicStatus($input: json!) {
    ${PUBLIC_STATUS_ACTION}(input: $input)
  }
`;

type AuthenticationMode = "service" | "user-or-service";

class HandlerInputError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "HandlerInputError";
  }
}

function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".").filter(Boolean)) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function buildRequestRoot(page: JsonRecord): JsonRecord {
  return {
    page,
    request: {
      path: page.path,
      url: page.url,
      query: isRecord(page.query) ? page.query : {},
      params: isRecord(page.params) ? page.params : {},
      languageCode: page.languageCode,
    },
  };
}

function stringifyInterpolatedValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (["string", "number", "boolean"].includes(typeof value)) return String(value);
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === "string").join(",");
  }
  return "";
}

export function resolveRequestTemplateValue(value: unknown, page: JsonRecord): unknown {
  if (typeof value !== "string") return value;
  const root = buildRequestRoot(page);
  const exact = value.match(/^\s*\{\{\s*@root\.(page|request)\.([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}\s*$/);
  if (exact) {
    return readPath(root, `${exact[1]}.${exact[2]}`);
  }
  return value.replace(
    /\{\{\s*@root\.(page|request)\.([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g,
    (_match, scope: string, path: string) => stringifyInterpolatedValue(
      readPath(root, `${scope}.${path}`),
    ),
  );
}

function functionConfig(request: ResolveRequest): JsonRecord {
  return isRecord(request.functionConfig) ? request.functionConfig : {};
}

function outboundConfig(request: ResolveRequest): JsonRecord {
  const config = functionConfig(request);
  if (!isRecord(config.outbound)) throw new HandlerInputError("missing_outbound_config");
  const allowedKeys = new Set(["service", "authentication", "query"]);
  if (Object.keys(config.outbound).some((key) => !allowedKeys.has(key))) {
    throw new HandlerInputError("unsupported_outbound_field");
  }
  if (!isRecord(config.outbound.query)) throw new HandlerInputError("missing_outbound_query");
  return config.outbound;
}

function authenticationMode(outbound: JsonRecord): AuthenticationMode {
  const value = outbound.authentication;
  if (value === undefined || value === null || value === "" || value === "service") {
    return "service";
  }
  if (value === "user-or-service") return value;
  throw new HandlerInputError("invalid_authentication_mode");
}

function normalizeTextFilter(
  value: unknown,
  field: "category" | "tag" | "q",
): string | string[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const maximumLength = field === "q" ? 200 : 100;
  if (typeof value === "string") {
    const normalized = value.trim();
    if (!normalized) return undefined;
    if (normalized.length > maximumLength) throw new HandlerInputError(`invalid_${field}`);
    return normalized;
  }
  if (
    Array.isArray(value)
    && value.length <= 20
    && value.every((item) => (
      typeof item === "string"
      && item.trim().length > 0
      && item.trim().length <= maximumLength
    ))
  ) {
    return value.map((item) => (item as string).trim());
  }
  throw new HandlerInputError(`invalid_${field}`);
}

function normalizeSafeInteger(
  value: unknown,
  field: "limit" | "offset",
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new HandlerInputError(`invalid_${field}`);
  }
  return parsed;
}

function normalizeScopeKey(value: unknown, field: "app_key" | "site_key"): string {
  const normalized = asNonEmptyString(value);
  const maximumLength = field === "app_key" ? 80 : 64;
  if (
    !normalized
    || normalized.length > maximumLength
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)
  ) {
    throw new HandlerInputError(`invalid_${field}`);
  }
  return normalized;
}

function buildCmsUpdatesQuery(configured: JsonRecord, page: JsonRecord): JsonRecord {
  const allowedKeys = new Set(["category", "tag", "q", "limit", "offset"]);
  if (Object.keys(configured).some((key) => !allowedKeys.has(key))) {
    throw new HandlerInputError("unsupported_query_field");
  }
  const category = normalizeTextFilter(resolveRequestTemplateValue(configured.category, page), "category");
  const tag = normalizeTextFilter(resolveRequestTemplateValue(configured.tag, page), "tag");
  const q = normalizeTextFilter(resolveRequestTemplateValue(configured.q, page), "q");
  const limit = normalizeSafeInteger(
    resolveRequestTemplateValue(configured.limit, page),
    "limit",
    CMS_UPDATES_DEFAULT_LIMIT,
    1,
    CMS_UPDATES_MAX_CONFIGURED_LIMIT,
  );
  const offset = normalizeSafeInteger(
    resolveRequestTemplateValue(configured.offset, page),
    "offset",
    0,
    0,
    CMS_UPDATES_MAX_OFFSET,
  );
  return {
    ...(category !== undefined ? { category } : {}),
    ...(tag !== undefined ? { tag } : {}),
    ...(q !== undefined ? { q } : {}),
    limit: Math.min(limit, CMS_UPDATES_PAGE_SIZE),
    offset,
  };
}

function buildCmsProductsQuery(configured: JsonRecord, page: JsonRecord): JsonRecord {
  const allowedKeys = new Set(["app_key", "site_key", "release_channel", "limit"]);
  if (Object.keys(configured).some((key) => !allowedKeys.has(key))) {
    throw new HandlerInputError("unsupported_query_field");
  }
  const appKey = normalizeScopeKey(resolveRequestTemplateValue(configured.app_key, page), "app_key");
  const siteKey = normalizeScopeKey(resolveRequestTemplateValue(configured.site_key, page), "site_key");
  const releaseChannel = asNonEmptyString(resolveRequestTemplateValue(configured.release_channel, page));
  if (releaseChannel !== "preview" && releaseChannel !== "prod") {
    throw new HandlerInputError("invalid_release_channel");
  }
  const limit = normalizeSafeInteger(
    resolveRequestTemplateValue(configured.limit, page),
    "limit",
    CMS_PRODUCTS_DEFAULT_LIMIT,
    1,
    CMS_PRODUCTS_MAX_LIMIT,
  );
  return { app_key: appKey, site_key: siteKey, release_channel: releaseChannel, limit };
}

function emptyCmsUpdatesResult(query: JsonRecord = {}): JsonRecord {
  return {
    items: [],
    pagination: {
      count: 0,
      total: 0,
      limit: typeof query.limit === "number" ? query.limit : CMS_UPDATES_DEFAULT_LIMIT,
      offset: typeof query.offset === "number" ? query.offset : 0,
    },
  };
}

function emptyCmsProductsResult(): JsonRecord {
  return { ok: false, items: [], featured: [], currently_building: null };
}

function emptyNotificationEnrollmentResult(): JsonRecord {
  return { available: false, permission: "default" };
}

function emptyPublicStatusResult(now: string): JsonRecord {
  return {
    ok: false,
    generated_at: now,
    overall_status: "unknown",
    counts: {
      components: 0,
      operational: 0,
      degraded: 0,
      outage: 0,
      maintenance: 0,
      unknown: 0,
    },
    components: [],
    message: "Current status is temporarily unavailable.",
  };
}

const PUBLIC_STATUSES = new Set(["outage", "degraded", "maintenance", "unknown", "operational"]);
const SIGNAL_CHECK_MAX_AGE_MS = 5 * 60 * 1000;

function sanitizeSignalChecks(value: unknown, now: string): JsonRecord {
  if (!isRecord(value) || value.ok !== true || !Array.isArray(value.signal_checks)) {
    throw new HandlerInputError("invalid_action_result");
  }
  const oldestCurrentCheck = Date.parse(now) - SIGNAL_CHECK_MAX_AGE_MS;
  const checks = value.signal_checks.slice(0, 20).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const key = asNonEmptyString(entry.key);
    const status = asNonEmptyString(entry.status);
    const checkedAt = Date.parse(asNonEmptyString(entry.checked_at) ?? "");
    if (!key || !/^[a-z][a-z-]{0,39}$/.test(key) || !status || !PUBLIC_STATUSES.has(status)
      || !Number.isFinite(checkedAt)) return [];
    return [{
      key,
      status: checkedAt < oldestCurrentCheck ? "unknown" : status,
      checked_at: new Date(checkedAt).toISOString(),
    }];
  });
  return { ok: true, checks };
}

function publicStatusComponentKeys(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > 200 ||
      !value.every((key) => typeof key === "string" && /^[a-z0-9][a-z0-9_-]{0,127}$/.test(key))) {
    throw new HandlerInputError("invalid_status_component_keys");
  }
  return value;
}

function sanitizePublicStatusResult(
  value: unknown,
  includeComponents?: string[],
  excludeComponents?: string[],
): JsonRecord {
  if (!isRecord(value) || value.ok !== true || !Array.isArray(value.components)) {
    throw new HandlerInputError("invalid_action_result");
  }
  const overallStatus = asNonEmptyString(value.overall_status);
  const generatedAt = asNonEmptyString(value.generated_at);
  if (!overallStatus || !PUBLIC_STATUSES.has(overallStatus) || !generatedAt || !Number.isFinite(Date.parse(generatedAt))) {
    throw new HandlerInputError("invalid_action_result");
  }
  const components = value.components.slice(0, 200).map((entry) => {
    if (!isRecord(entry)) throw new HandlerInputError("invalid_action_result");
    const key = asNonEmptyString(entry.key);
    const name = asNonEmptyString(entry.name);
    const status = asNonEmptyString(entry.status);
    if (!key || !name || !status || !PUBLIC_STATUSES.has(status)) {
      throw new HandlerInputError("invalid_action_result");
    }
    const description = asNonEmptyString(entry.description);
    const groupKey = asNonEmptyString(entry.group_key);
    const groupLabel = asNonEmptyString(entry.group_label);
    const message = asNonEmptyString(entry.message);
    const lastCheckedAt = asNonEmptyString(entry.last_checked_at);
    return {
      key: key.slice(0, 128),
      name: name.slice(0, 160),
      status,
      ...(description ? { description: description.slice(0, 600) } : {}),
      ...(groupKey ? { group_key: groupKey.slice(0, 128) } : {}),
      ...(groupLabel ? { group_label: groupLabel.slice(0, 160) } : {}),
      ...(message ? { message: message.slice(0, 600) } : {}),
      ...(lastCheckedAt && Number.isFinite(Date.parse(lastCheckedAt))
        ? { last_checked_at: lastCheckedAt }
        : {}),
    };
  }).filter(({ key }) =>
    (!includeComponents || includeComponents.includes(key)) && !excludeComponents?.includes(key),
  );
  const count = (status: string) => components.filter((component) => component.status === status).length;
  return {
    ok: true,
    generated_at: generatedAt,
    overall_status: includeComponents || excludeComponents
      ? [...PUBLIC_STATUSES].find((status) => components.some((component) => component.status === status)) ?? "unknown"
      : overallStatus,
    counts: {
      components: components.length,
      operational: count("operational"),
      degraded: count("degraded"),
      outage: count("outage"),
      maintenance: count("maintenance"),
      unknown: count("unknown"),
    },
    components,
  };
}

function decodeBrowserSubscriptionProof(value: unknown): {
  encoded: string;
  subscriptionId: string;
  installationId: string;
} | undefined {
  const encoded = asNonEmptyString(value);
  if (
    !encoded
    || encoded.length < 40
    || encoded.length > 2048
    || !/^[A-Za-z0-9_-]+$/.test(encoded)
  ) return undefined;
  try {
    const normalized = encoded.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    const decoded = new TextDecoder().decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
    const parsed = JSON.parse(decoded) as unknown;
    if (!isRecord(parsed)) return undefined;
    const subscriptionId = asNonEmptyString(parsed.subscriptionId);
    const installationId = asNonEmptyString(parsed.installationId);
    const secret = asNonEmptyString(parsed.secret);
    if (!subscriptionId || !installationId || !secret || secret.length < 32 || secret.length > 512) {
      return undefined;
    }
    return { encoded, subscriptionId, installationId };
  } catch {
    return undefined;
  }
}

function extractActionResult(data: JsonRecord, action: string): unknown {
  let result = data[action];
  if (typeof result === "string") {
    try {
      result = JSON.parse(result) as unknown;
    } catch {
      throw new HandlerInputError("invalid_action_json");
    }
  }
  return result;
}

const builtinHandler: RuntimeHandler = async ({ request }) => {
  const key = request.handlerKey.replace(/^builtin\./, "").trim().toLowerCase();
  const now = new Date(request.context.now);
  if (!Number.isFinite(now.getTime())) throw new HandlerInputError("invalid_now");
  if (key === "current_year") return now.getUTCFullYear();
  if (key === "current_iso_date") return now.toISOString().slice(0, 10);
  if (key === "current_iso_datetime") return now.toISOString();
  if (key === "site_key") return request.context.siteKey;
  if (key === "release_channel") return request.context.releaseChannel;
  if (key === "static_text") return asNonEmptyString(functionConfig(request).value) ?? "";
  throw new HandlerInputError("unsupported_builtin_handler");
};

const cmsUpdatesHandler: RuntimeHandler = async ({ request, env, dependencies }) => {
  let query: JsonRecord = {};
  try {
    const outbound = outboundConfig(request);
    if (outbound.service !== "cms_updates") throw new HandlerInputError("handler_service_mismatch");
    const auth = authenticationMode(outbound);
    query = buildCmsUpdatesQuery(outbound.query as JsonRecord, request.context.page);
    const authorization = auth === "user-or-service"
      ? asBearerAuthorization(request.context.authorization)
      : undefined;
    const usePreviewCache = auth === "service"
      && request.context.siteKey === "external"
      && request.context.releaseChannel === "preview";
    const cachePath = request.context.page.path;
    const sourceQuery = usePreviewCache
      ? {
        ...query,
        site_key: "external",
        release_channel: "preview",
        ...(typeof cachePath === "string" ? { cache_path: cachePath } : {}),
      }
      : query;
    const data = await executeGraphQL(
      env,
      dependencies.fetch ?? fetch,
      CMS_UPDATES_MUTATION,
      { input: { query: sourceQuery } },
      { authorization },
    );
    const result = extractActionResult(data, CMS_UPDATES_ACTION);
    if (!isRecord(result) || !Array.isArray(result.items) || !isRecord(result.pagination)) {
      throw new HandlerInputError("invalid_action_result");
    }
    const limit = query.limit as number;
    const offset = query.offset as number;
    const items = result.items.slice(0, limit);
    const total = result.pagination.total;
    if (!Number.isSafeInteger(total) || (total as number) < 0) {
      throw new HandlerInputError("invalid_action_pagination");
    }
    return {
      ...result,
      items,
      pagination: { ...result.pagination, count: items.length, total, limit, offset },
    };
  } catch (error) {
    console.error("ssr_function_handler_failed", {
      handler: "outbound.cms_updates",
      tokenKey: request.tokenKey,
      code: error instanceof HandlerInputError ? error.code : "service_request_failed",
    });
    return emptyCmsUpdatesResult(query);
  }
};

const cmsProductsHandler: RuntimeHandler = async ({ request, env, dependencies }) => {
  try {
    const outbound = outboundConfig(request);
    if (outbound.service !== "cms_products") throw new HandlerInputError("handler_service_mismatch");
    if (authenticationMode(outbound) !== "service") {
      throw new HandlerInputError("forbidden_authentication_mode");
    }
    const query = buildCmsProductsQuery(outbound.query as JsonRecord, request.context.page);
    const data = await executeGraphQL(
      env,
      dependencies.fetch ?? fetch,
      CMS_PRODUCTS_MUTATION,
      { input: { query } },
    );
    const result = extractActionResult(data, CMS_PRODUCTS_ACTION);
    if (
      !isRecord(result)
      || result.ok !== true
      || !Array.isArray(result.items)
      || !Array.isArray(result.featured)
      || (result.currently_building !== null && !isRecord(result.currently_building))
    ) {
      throw new HandlerInputError("invalid_action_result");
    }
    const limit = query.limit as number;
    return {
      ok: true,
      items: result.items.slice(0, limit),
      featured: result.featured.slice(0, limit),
      currently_building: result.currently_building,
    };
  } catch (error) {
    console.error("ssr_function_handler_failed", {
      handler: "outbound.cms_products",
      tokenKey: request.tokenKey,
      code: error instanceof HandlerInputError ? error.code : "service_request_failed",
    });
    return emptyCmsProductsResult();
  }
};

const cmsChangelogHandler: RuntimeHandler = async ({ request, dependencies }) => {
  let query: JsonRecord = {};
  try {
    const outbound = outboundConfig(request);
    if (outbound.service !== "cms_changelog") throw new HandlerInputError("handler_service_mismatch");
    if (authenticationMode(outbound) !== "service") {
      throw new HandlerInputError("forbidden_authentication_mode");
    }
    query = Object.fromEntries(Object.entries(outbound.query as JsonRecord).map(([key, value]) => [
      key,
      resolveRequestTemplateValue(value, request.context.page),
    ]));
    const fetcher = dependencies.fetch;
    return fetcher
      ? requestChangelog(query, async () => {
          const { createChangelogFeedLoader } = await import("./changelog");
          return createChangelogFeedLoader(fetcher)();
        })
      : requestChangelog(query);
  } catch (error) {
    console.error("ssr_function_handler_failed", {
      handler: "outbound.cms_changelog",
      tokenKey: request.tokenKey,
      code: error instanceof HandlerInputError ? error.code : "service_request_failed",
    });
    return unavailableChangelogResult(query);
  }
};

const notificationEnrollmentHandler: RuntimeHandler = async ({ request, env, dependencies }) => {
  const fallback = emptyNotificationEnrollmentResult();
  try {
    const outbound = outboundConfig(request);
    if (outbound.service !== "notification_enrollment") {
      throw new HandlerInputError("handler_service_mismatch");
    }
    if (authenticationMode(outbound) !== "service") {
      throw new HandlerInputError("forbidden_authentication_mode");
    }
    if (Object.keys(outbound.query as JsonRecord).length !== 0) {
      throw new HandlerInputError("unsupported_query_field");
    }
    const proof = decodeBrowserSubscriptionProof(request.context.browserSubscriptionProof);
    if (!proof) return fallback;
    const data = await executeGraphQL(
      env,
      dependencies.fetch ?? fetch,
      NOTIFICATION_ENROLLMENT_MUTATION,
      { input: { body: {
        browser_subscription_id: proof.subscriptionId,
        browser_installation_id: proof.installationId,
      } } },
      { browserSubscriptionProof: proof.encoded },
    );
    const rawResult = extractActionResult(data, NOTIFICATION_ENROLLMENT_ACTION);
    const envelope = isRecord(rawResult) ? rawResult : undefined;
    const result = isRecord(envelope?.body) ? envelope.body : envelope;
    if (
      !result
      || result.ok === false
      || asNonEmptyString(result.browser_subscription_id) !== proof.subscriptionId
      || asNonEmptyString(result.browser_installation_id) !== proof.installationId
    ) {
      throw new HandlerInputError("invalid_action_result");
    }
    const permission = asNonEmptyString(result.permission);
    if (!permission || !["default", "denied", "granted", "unsupported"].includes(permission)) {
      throw new HandlerInputError("invalid_permission");
    }
    const status = asNonEmptyString(result.status);
    const email = asNonEmptyString(result.user_email);
    const emailValidationId = asNonEmptyString(result.email_validation_id);
    const emailValidationStatus = asNonEmptyString(result.email_validation_status);
    return {
      available: status === "active" && permission === "granted",
      permission,
      ...(email ? { email: email.slice(0, 254) } : {}),
      ...(emailValidationId ? { emailValidationId: emailValidationId.slice(0, 128) } : {}),
      ...(emailValidationStatus
        && ["pending", "validated", "failed", "expired"].includes(emailValidationStatus)
        ? { emailValidationStatus }
        : {}),
      ...(typeof result.routine_notifications_enabled === "boolean"
        ? { routineNotificationsEnabled: result.routine_notifications_enabled }
        : {}),
    };
  } catch (error) {
    console.error("ssr_function_handler_failed", {
      handler: "outbound.notification_enrollment",
      tokenKey: request.tokenKey,
      code: error instanceof HandlerInputError ? error.code : "service_request_failed",
    });
    return fallback;
  }
};

const publicStatusHandler: RuntimeHandler = async ({ request, env, dependencies }) => {
  let signalChecksOnly = false;
  try {
    const outbound = outboundConfig(request);
    if (outbound.service !== "public_status") {
      throw new HandlerInputError("handler_service_mismatch");
    }
    if (authenticationMode(outbound) !== "service") {
      throw new HandlerInputError("forbidden_authentication_mode");
    }
    const query = outbound.query as JsonRecord;
    if (Object.keys(query).some((key) => !["include_components", "exclude_components", "view"].includes(key))) {
      throw new HandlerInputError("unsupported_query_field");
    }
    signalChecksOnly = query.view === "signal_checks";
    if (query.view !== undefined && !signalChecksOnly) {
      throw new HandlerInputError("unsupported_status_view");
    }
    const includeComponents = publicStatusComponentKeys(query.include_components);
    const excludeComponents = publicStatusComponentKeys(query.exclude_components);
    if (signalChecksOnly && (includeComponents || excludeComponents)) {
      throw new HandlerInputError("unsupported_status_filter");
    }
    const data = await executeGraphQL(
      env,
      dependencies.fetch ?? fetch,
      PUBLIC_STATUS_MUTATION,
      { input: {
        action: "public_summary",
        site_key: request.context.siteKey,
        release_channel: request.context.releaseChannel,
        ...(signalChecksOnly ? { include_signal_checks: true } : {}),
      } },
    );
    const result = extractActionResult(data, PUBLIC_STATUS_ACTION);
    return signalChecksOnly
      ? sanitizeSignalChecks(result, request.context.now)
      : sanitizePublicStatusResult(result, includeComponents, excludeComponents);
  } catch (error) {
    console.error("ssr_function_handler_failed", {
      handler: "outbound.public_status",
      tokenKey: request.tokenKey,
      code: error instanceof HandlerInputError ? error.code : "service_request_failed",
    });
    return signalChecksOnly
      ? { ok: false, checks: [] }
      : emptyPublicStatusResult(request.context.now);
  }
};

const handlers: Readonly<Record<string, RuntimeHandler>> = Object.freeze({
  "builtin.current_year": builtinHandler,
  "builtin.current_iso_date": builtinHandler,
  "builtin.current_iso_datetime": builtinHandler,
  "builtin.site_key": builtinHandler,
  "builtin.release_channel": builtinHandler,
  "builtin.static_text": builtinHandler,
  "outbound.cms_updates": cmsUpdatesHandler,
  "outbound.cms_products": cmsProductsHandler,
  "outbound.cms_changelog": cmsChangelogHandler,
  "outbound.notification_enrollment": notificationEnrollmentHandler,
  "outbound.public_status": publicStatusHandler,
  "runtime.member_apps": createMemberAppsHandler(),
});

export function resolveHandlerName(request: ResolveRequest): string | undefined {
  const explicit = request.handlerKey.trim();
  if (request.functionKind === "runtime") return explicit || undefined;
  if (request.functionKind === "builtin") {
    return explicit.startsWith("builtin.") ? explicit : `builtin.${explicit}`;
  }
  if (request.functionKind === "outbound") {
    const config = functionConfig(request);
    const outbound = isRecord(config.outbound) ? config.outbound : undefined;
    const service = asNonEmptyString(outbound?.service);
    return service ? `outbound.${service}` : undefined;
  }
  return undefined;
}

export async function resolveRegisteredFunction(context: HandlerContext): Promise<unknown> {
  const handlerName = resolveHandlerName(context.request);
  const handler = handlerName ? handlers[handlerName] : undefined;
  if (!handlerName || !handler) throw new HandlerInputError("handler_not_registered");
  return handler({
    ...context,
    request: { ...context.request, handlerKey: handlerName },
  });
}

export const registeredHandlers = Object.freeze(Object.keys(handlers));
