import assert from "node:assert/strict";
import test from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createMemberAppsHandler } from "../src/member-apps";
import { createRuntimeWorker } from "../src/index";
import {
  changelogConstants,
  parseChangelogFeed,
  requestChangelog,
} from "../src/changelog";
import { resetGraphQLTokenCacheForTests } from "../src/graphql";
import type { RuntimeEnv } from "../src/contracts";

function requestBody(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    tokenKey: "system.any_future_token",
    functionKind: "builtin",
    handlerKey: "current_year",
    functionConfig: {},
    outputType: "text",
    context: {
      siteKey: "external",
      releaseChannel: "preview",
      now: "2026-12-02T12:00:00.000Z",
      page: { query: {}, params: {} },
    },
    ...overrides,
  };
}

async function invoke(
  body: unknown,
  env: RuntimeEnv = {},
  fetcher?: typeof fetch,
) {
  const worker = createRuntimeWorker(fetcher ? { fetch: fetcher } : {});
  const response = await worker.fetch(new Request("https://ssr.internal/v1/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }), env);
  return { response, payload: await response.json() as Record<string, unknown> };
}

test("arbitrary Directus token names can use a GitHub-registered handler", async () => {
  const { response, payload } = await invoke(requestBody());
  assert.equal(response.status, 200);
  assert.deepEqual(payload, { ok: true, value: 2026 });

  const site = await invoke(requestBody({ handlerKey: "site_key" }));
  assert.equal(site.payload.value, "external");
});

test("rejects unregistered handlers and malformed tokens", async () => {
  const missing = await invoke(requestBody({
    functionKind: "runtime",
    handlerKey: "custom.not_deployed",
  }));
  assert.equal(missing.response.status, 422);
  assert.equal(missing.payload.error, "function_resolution_failed");

  const malformed = await invoke(requestBody({ tokenKey: "not-system" }));
  assert.equal(malformed.response.status, 400);
  assert.equal(malformed.payload.error, "invalid_request");
});

test("migrated product catalog resolves through the GraphQL binding", async () => {
  resetGraphQLTokenCacheForTests();
  let graphQlBody: Record<string, unknown> | undefined;
  let graphQlAuthorization = "";
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch(_input, init) {
        graphQlAuthorization = new Headers(init?.headers).get("authorization") ?? "";
        graphQlBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ data: {
          gravitee_cms_content_resolver_api_list_cms_products_products_get: {
            ok: true,
            items: [{ name: "SnapSpot" }],
            featured: [{ name: "SnapSpot" }],
            currently_building: { name: "Building" },
          },
        } });
      },
    },
  };
  const fetcher: typeof fetch = async (input) => {
    assert.equal(String(input), "https://auth.example.test/token");
    return Response.json({ access_token: "service-token", expires_in: 300 });
  };
  const body = requestBody({
    tokenKey: "system.product_catalog",
    functionKind: "outbound",
    handlerKey: "cms_products",
    functionConfig: { outbound: {
      service: "cms_products",
      authentication: "service",
      query: {
        app_key: "suncoast-systems",
        site_key: "external",
        release_channel: "preview",
        limit: 12,
      },
    } },
    outputType: "json",
  });
  const { response, payload } = await invoke(body, env, fetcher);
  assert.equal(response.status, 200);
  assert.equal(graphQlAuthorization, "Bearer service-token");
  assert.match(String(graphQlBody?.query), /ListCmsProducts/);
  assert.deepEqual(payload.value, {
    ok: true,
    items: [{ name: "SnapSpot" }],
    featured: [{ name: "SnapSpot" }],
    currently_building: { name: "Building" },
  });
});

test("migrated updates functions interpolate request data and retain the five-item cap", async () => {
  resetGraphQLTokenCacheForTests();
  let queryInput: Record<string, unknown> | undefined;
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch(_input, init) {
        const request = JSON.parse(String(init?.body)) as { variables: { input: { query: Record<string, unknown> } } };
        queryInput = request.variables.input.query;
        return Response.json({ data: {
          gravitee_cms_content_resolver_api_list_cms_updates_updates_get: {
            items: Array.from({ length: 8 }, (_, index) => ({ id: index })),
            pagination: { total: 8 },
          },
        } });
      },
    },
  };
  const fetcher: typeof fetch = async () => Response.json({ access_token: "service-token", expires_in: 300 });
  const base = requestBody({
    tokenKey: "system.cms_updates-call-21489c798cf8",
    functionKind: "outbound",
    functionConfig: { outbound: {
      service: "cms_updates",
      query: {
        category: "{{@root.page.query.category}}",
        q: "{{@root.page.query.q}}",
        limit: 20,
        offset: 0,
      },
    } },
    context: {
      siteKey: "external",
      releaseChannel: "preview",
      now: "2026-12-02T12:00:00.000Z",
      page: {
        path: "/updates",
        query: { category: "platform", q: "preferences", cache_path: "/ignored" },
        params: {},
      },
    },
  });
  const { payload } = await invoke(base, env, fetcher);
  assert.deepEqual(queryInput, {
    category: "platform", q: "preferences", limit: 5, offset: 0,
    site_key: "external", release_channel: "preview", cache_path: "/updates",
  });
  const value = payload.value as { items: unknown[]; pagination: { count: number; total: number } };
  assert.equal(value.items.length, 5);
  assert.deepEqual(value.pagination, { total: 8, count: 5, limit: 5, offset: 0 });

  await invoke({
    ...base,
    context: { ...base.context, page: { ...base.context.page, path: "/updates/a-story" } },
  }, env, fetcher);
  assert.equal(queryInput?.cache_path, "/updates/a-story");

  await invoke({ ...base, context: { ...base.context, releaseChannel: "prod" } }, env, fetcher);
  assert.deepEqual(queryInput, { category: "platform", q: "preferences", limit: 5, offset: 0 });

  await invoke({
    ...base,
    functionConfig: { outbound: { service: "cms_updates", authentication: "user-or-service", query: { q: "preferences" } } },
    context: { ...base.context, authorization: "Bearer visitor-token" },
  }, env, fetcher);
  assert.deepEqual(queryInput, { q: "preferences", limit: 5, offset: 0 });
});

test("migrated changelog executes without credentials and preserves filtering", async () => {
  let calls = 0;
  const feed = {
    schema_version: 1,
    entries: [
      {
        slug: "website-1-0-1-000000000001",
        product_key: "website",
        product_label: "Website",
        version: "1.0.1",
        title: "Preferences fix",
        summary: "Improved preferences",
        released_at: "2026-12-01T12:00:00Z",
        changes: [{ type_key: "fix", title: "Preferences" }],
      },
      {
        slug: "website-1-0-2-000000000002",
        product_key: "website",
        product_label: "Website",
        version: "1.0.2",
        title: "Feature",
        summary: "Another change",
        released_at: "2026-12-02T12:00:00Z",
        changes: [{ type_key: "feature", title: "New page" }],
      },
    ],
  };
  const fetcher: typeof fetch = async (input, init) => {
    calls += 1;
    assert.equal(String(input), changelogConstants.feedUrl);
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    return new Response(JSON.stringify(feed), { headers: { "content-type": "text/plain" } });
  };
  const body = requestBody({
    tokenKey: "system.changelog_list",
    functionKind: "outbound",
    handlerKey: "cms_changelog",
    functionConfig: { outbound: {
      service: "cms_changelog",
      authentication: "service",
      query: {
        type: "{{@root.page.query.type}}",
        product: "{{@root.page.query.product}}",
        q: "{{@root.page.query.q}}",
        page: "{{@root.page.query.page}}",
        limit: 10,
      },
    } },
    context: {
      siteKey: "external",
      releaseChannel: "preview",
      now: "2026-12-02T12:00:00.000Z",
      page: { query: { type: "fix", q: "preferences" }, params: {} },
    },
  });
  const { payload } = await invoke(body, {}, fetcher);
  const value = payload.value as { ok: boolean; items: unknown[]; selected: Record<string, unknown> };
  assert.equal(value.ok, true);
  assert.equal(value.items.length, 1);
  assert.deepEqual(value.selected, { type: "fix", product: "", q: "preferences" });
  assert.equal(calls, 1);
});

test("changelog pagination keeps all releases from the same UTC day together", async () => {
  const entries = Array.from({ length: 12 }, (_, index) => {
    const day = String(12 - index).padStart(2, "0");
    return {
      slug: `website-daily-${(index + 1).toString(16).padStart(12, "0")}`,
      product_key: "website",
      product_label: "Website",
      version: `1.0.${12 - index}`,
      title: `Daily update ${day}`,
      summary: `Changes for December ${day}`,
      released_at: `2026-12-${day}T12:00:00Z`,
      changes: [{ type_key: "improvement", title: `Improvement ${day}` }],
    };
  });
  entries.push({
    slug: "website-extra-00000000000d",
    product_key: "website",
    product_label: "Website",
    version: "1.1.0",
    title: "Second release on December 12",
    summary: "Another release from the same day",
    released_at: "2026-12-12T08:00:00Z",
    changes: [{ type_key: "fix", title: "Same-day fix" }],
  });
  const parsed = parseChangelogFeed({ schema_version: 1, entries });

  const first = await requestChangelog(
    { limit: 10, page: 1 },
    async () => ({ entries: parsed, stale: false }),
  );
  assert.equal(first.items.length, 11);
  assert.equal(first.pagination.day_count, 10);
  assert.equal(first.pagination.total_days, 12);
  assert.equal(first.pagination.total, 13);
  assert.equal(first.pagination.page_count, 2);
  assert.equal(first.pagination.next_href, "/changelog?page=2");
  assert.equal(new Set(first.items.map((item) => item.datetime.slice(0, 10))).size, 10);

  const second = await requestChangelog(
    { limit: 10, page: 2 },
    async () => ({ entries: parsed, stale: false }),
  );
  assert.equal(second.items.length, 2);
  assert.equal(second.pagination.day_count, 2);
  assert.equal(second.pagination.offset, 10);
  assert.equal(second.pagination.previous_href, "/changelog");
});

test("notification enrollment resolves private browser ownership state server-side", async () => {
  resetGraphQLTokenCacheForTests();
  const proof = Buffer.from(JSON.stringify({
    subscriptionId: "subscription-1",
    installationId: "installation-1",
    secret: "s".repeat(40),
  })).toString("base64url");
  let proofHeader = "";
  let variables: Record<string, unknown> | undefined;
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch(_input, init) {
        proofHeader = new Headers(init?.headers).get("x-suncoast-browser-subscription-proof") ?? "";
        const request = JSON.parse(String(init?.body)) as { variables: Record<string, unknown> };
        variables = request.variables;
        return Response.json({ data: {
          gravitee_platform_notification_api_resolvebrowsersubscription: {
            ok: true,
            browser_subscription_id: "subscription-1",
            browser_installation_id: "installation-1",
            status: "active",
            permission: "granted",
            user_email: "person@example.com",
            email_validation_id: "validation-1",
            email_validation_status: "validated",
            routine_notifications_enabled: true,
            notification_link: { secret_metadata: "must-not-be-exposed" },
          },
        } });
      },
    },
  };
  const fetcher: typeof fetch = async () => Response.json({ access_token: "service-token", expires_in: 300 });
  const body = requestBody({
    tokenKey: "system.participation_enrollment",
    functionKind: "runtime",
    handlerKey: "outbound.notification_enrollment",
    functionConfig: { outbound: {
      service: "notification_enrollment",
      authentication: "service",
      query: {},
    } },
    outputType: "json",
    context: {
      siteKey: "external",
      releaseChannel: "preview",
      now: "2026-12-03T12:00:00.000Z",
      page: { path: "/updates", query: {}, params: {} },
      browserSubscriptionProof: proof,
    },
  });
  const { response, payload } = await invoke(body, env, fetcher);
  assert.equal(response.status, 200);
  assert.equal(proofHeader, proof);
  assert.deepEqual(variables, { input: { body: {
    browser_subscription_id: "subscription-1",
    browser_installation_id: "installation-1",
  } } });
  assert.deepEqual(payload.value, {
    available: true,
    permission: "granted",
    email: "person@example.com",
    emailValidationId: "validation-1",
    emailValidationStatus: "validated",
    routineNotificationsEnabled: true,
  });
  assert.equal(JSON.stringify(payload).includes("must-not-be-exposed"), false);
  assert.equal(JSON.stringify(payload).includes("s".repeat(40)), false);
});

test("notification enrollment safely renders unregistered state without a proof cookie", async () => {
  let calls = 0;
  const body = requestBody({
    tokenKey: "system.participation_enrollment",
    functionKind: "runtime",
    handlerKey: "outbound.notification_enrollment",
    functionConfig: { outbound: {
      service: "notification_enrollment",
      authentication: "service",
      query: {},
    } },
    outputType: "json",
  });
  const { payload } = await invoke(body, {}, async () => {
    calls += 1;
    throw new Error("must not fetch");
  });
  assert.deepEqual(payload.value, { available: false, permission: "default" });
  assert.equal(calls, 0);
});

test("public status resolves through the runtime status action and exposes only public fields", async () => {
  resetGraphQLTokenCacheForTests();
  let variables: Record<string, unknown> | undefined;
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch(_input, init) {
        const request = JSON.parse(String(init?.body)) as { variables: Record<string, unknown> };
        variables = request.variables;
        return Response.json({ data: {
          gravitee_runtime_status_api_hasurafetchruntimestatus: {
            ok: true,
            generated_at: "2026-12-05T16:00:00.000Z",
            overall_status: "degraded",
            counts: { components: 999, operational: 999 },
            components: [{
              key: "public-site",
              name: "Public website",
              description: "Website delivery",
              group_key: "web",
              group_label: "Web",
              status: "degraded",
              message: "Some requests are slower than expected.",
              last_checked_at: "2026-12-05T15:59:58.000Z",
              source_config: { url: "http://internal-service", authorization: "secret" },
              raw_error: "must-not-be-exposed",
            }],
          },
        } });
      },
    },
  };
  const fetcher: typeof fetch = async () => Response.json({ access_token: "service-token", expires_in: 300 });
  const body = requestBody({
    tokenKey: "system.public_status",
    functionKind: "runtime",
    handlerKey: "outbound.public_status",
    functionConfig: { outbound: {
      service: "public_status",
      authentication: "service",
      query: {},
    } },
    outputType: "json",
  });
  const { response, payload } = await invoke(body, env, fetcher);
  assert.equal(response.status, 200);
  assert.deepEqual(variables, { input: {
    action: "public_summary",
    site_key: "external",
    release_channel: "preview",
  } });
  const serialized = JSON.stringify(payload.value);
  assert.equal(serialized.includes("internal-service"), false);
  assert.equal(serialized.includes("must-not-be-exposed"), false);
  assert.deepEqual(payload.value, {
    ok: true,
    generated_at: "2026-12-05T16:00:00.000Z",
    overall_status: "degraded",
    counts: { components: 1, operational: 0, degraded: 1, outage: 0, maintenance: 0, unknown: 0 },
    components: [{
      key: "public-site",
      name: "Public website",
      status: "degraded",
      description: "Website delivery",
      group_key: "web",
      group_label: "Web",
      message: "Some requests are slower than expected.",
      last_checked_at: "2026-12-05T15:59:58.000Z",
    }],
  });
});

test("public status recalculates the badge and counts for displayed components", async () => {
  resetGraphQLTokenCacheForTests();
  const inputs: unknown[] = [];
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch(_input, init) {
        inputs.push(JSON.parse(String(init?.body)).variables.input);
        return Response.json({ data: {
          gravitee_runtime_status_api_hasurafetchruntimestatus: {
            ok: true,
            generated_at: "2026-12-05T16:00:00.000Z",
            overall_status: "outage",
            components: [
              { key: "signal", name: "Signal", status: "outage" },
              { key: "website", name: "Website", status: "operational" },
              { key: "delivery", name: "Delivery", status: "degraded" },
            ],
          },
        } });
      },
    },
  };
  const fetcher: typeof fetch = async () => Response.json({ access_token: "service-token", expires_in: 300 });
  const baseRequest = requestBody({
    functionKind: "runtime",
    handlerKey: "outbound.public_status",
    outputType: "json",
  });
  const display = async (query: Record<string, unknown>, releaseChannel = "preview") => {
    const { payload } = await invoke({
      ...baseRequest,
      context: { ...baseRequest.context, releaseChannel },
      functionConfig: { outbound: { service: "public_status", authentication: "service", query } },
    }, env, fetcher);
    return payload.value as {
      ok: boolean;
      overall_status: string;
      counts: Record<string, number>;
      components: Array<{ key: string }>;
    };
  };

  const www = await display({ exclude_components: ["signal"] });
  assert.deepEqual(www.components.map(({ key }) => key), ["website", "delivery"]);
  assert.equal(www.overall_status, "degraded");
  assert.deepEqual(www.counts, { components: 2, operational: 1, degraded: 1, outage: 0, maintenance: 0, unknown: 0 });

  const signal = await display({ include_components: ["signal"] }, "prod");
  assert.deepEqual(signal.components.map(({ key }) => key), ["signal"]);
  assert.equal(signal.overall_status, "outage");
  assert.equal(signal.counts.outage, 1);

  const noMatch = await display({ include_components: ["missing"] });
  assert.deepEqual(noMatch.components, []);
  assert.equal(noMatch.overall_status, "unknown");

  const invalid = await display({ include_components: ["{{@root.request.query.component}}"] });
  assert.equal(invalid.ok, false);
  assert.deepEqual(inputs, ["preview", "prod", "preview"].map((release_channel) => ({
    action: "public_summary", site_key: "external", release_channel,
  })));
});

test("Signal health uses the request's release and exposes only individual check results", async () => {
  resetGraphQLTokenCacheForTests();
  const inputs: unknown[] = [];
  const checkedAt = "2026-12-28T13:00:00.000Z";
  const staleCheck = "2026-12-28T12:50:00.000Z";
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch(_input, init) {
        const input = JSON.parse(String(init?.body)).variables.input;
        inputs.push(input);
        return Response.json({ data: {
          gravitee_runtime_status_api_hasurafetchruntimestatus: {
            ok: true,
            signal_checks: [
              { key: "website", status: input.release_channel === "prod" ? "operational" : "outage", checked_at: checkedAt },
              { key: "research-api", status: "operational", checked_at: checkedAt, raw_error: "private detail" },
              { key: "async-model-service", status: "operational", checked_at: staleCheck },
              { key: "ollama", status: "broken", checked_at: checkedAt },
              { key: "openwebui", status: "operational", checked_at: "bad timestamp" },
            ],
            components: [{ key: "www", name: "WWW", status: "operational" }],
          },
        } });
      },
    },
  };
  const fetcher: typeof fetch = async () => Response.json({ access_token: "service-token", expires_in: 300 });
  for (const releaseChannel of ["preview", "prod"] as const) {
    const base = requestBody({
      tokenKey: "system.signal_health",
      functionKind: "runtime",
      handlerKey: "outbound.public_status",
      outputType: "json",
      functionConfig: { outbound: { service: "public_status", authentication: "service", query: { view: "signal_checks" } } },
    });
    const { payload } = await invoke({
      ...base,
      context: { ...base.context, releaseChannel, now: "2026-12-28T13:01:00.000Z" },
    }, env, fetcher);
    assert.deepEqual(payload.value, { ok: true, checks: [
      { key: "website", status: releaseChannel === "prod" ? "operational" : "outage", checked_at: checkedAt },
      { key: "research-api", status: "operational", checked_at: checkedAt },
      { key: "async-model-service", status: "unknown", checked_at: staleCheck },
    ] });
  }
  assert.deepEqual(inputs, ["preview", "prod"].map((release_channel) => ({
    action: "public_summary", site_key: "external", release_channel, include_signal_checks: true,
  })));
});

test("public status renders an honest unknown state when the action fails", async () => {
  resetGraphQLTokenCacheForTests();
  const env: RuntimeEnv = {
    AUTH_TOKEN_URL: "https://auth.example.test/token",
    AUTH_AUDIENCE: "graphql-api",
    AUTH_CLIENT_ID: "client",
    AUTH_CLIENT_SECRET: "secret",
    GRAPHQL: {
      async fetch() {
        return Response.json({ errors: [{ message: "unavailable" }] });
      },
    },
  };
  const body = requestBody({
    tokenKey: "system.public_status",
    functionKind: "runtime",
    handlerKey: "outbound.public_status",
    functionConfig: { outbound: { service: "public_status", authentication: "service", query: {} } },
    outputType: "json",
  });
  const { payload } = await invoke(body, env, async () => Response.json({ access_token: "service-token", expires_in: 300 }));
  assert.deepEqual(payload.value, {
    ok: false,
    generated_at: "2026-12-02T12:00:00.000Z",
    overall_status: "unknown",
    counts: { components: 0, operational: 0, degraded: 0, outage: 0, maintenance: 0, unknown: 0 },
    components: [],
    message: "Current status is temporarily unavailable.",
  });
});

test("member apps only include access granted to a verified website user", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const handler = createMemberAppsHandler(createLocalJWKSet({ keys: [await exportJWK(publicKey)] }));
  const issuer = "https://auth.suncoast.systems/realms/external";
  const product = {
    key: "research", label: "Suncoast Signal",
    launch_url: "https://billing-preview.suncoast.systems/launch/research",
    required_roles: ["preview-testers"], any_of_roles: ["storage-1gb", "storage-5gb"],
  };
  const token = (roles: string[], options: { iss?: string; azp?: string; exp?: string; type?: string } = {}) =>
    new SignJWT({ azp: options.azp ?? "auth-gateway-public", typ: options.type ?? "Bearer", suncoast_roles: roles })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(options.iss ?? issuer).setSubject("test-viewer").setExpirationTime(options.exp ?? "5m")
      .sign(privateKey);
  async function lookup(authorization?: string, apps = [product]) {
    return handler({
      request: {
        version: 1, tokenKey: "system.member_apps", functionKind: "runtime", handlerKey: "runtime.member_apps",
        functionConfig: { apps },
        context: { siteKey: "external", releaseChannel: "preview", now: new Date().toISOString(), page: {}, authorization },
      },
      env: {},
      dependencies: {},
    });
  }
  const empty = { signed_in: false, has_apps: false, apps: [], by_key: {} };
  const noAccess = { ...empty, signed_in: true };
  const member = { key: "research", label: "Suncoast Signal", href: product.launch_url };
  const roles = ["Preview-Testers", "Storage-1GB"];
  const memberAuthorization = "Bearer " + await token(roles);
  assert.deepEqual((await invoke(requestBody({
    tokenKey: "system.member_apps", functionKind: "runtime", handlerKey: "runtime.member_apps",
  }))).payload.value, empty);
  assert.deepEqual(await lookup(), empty);
  assert.deepEqual(await lookup("Bearer invalid"), empty);
  assert.deepEqual(await lookup("Bearer " + await token(roles, { iss: "https://other.test" })), empty);
  assert.deepEqual(await lookup("Bearer " + await token(roles, { azp: "other-client" })), empty);
  assert.deepEqual(await lookup("Bearer " + await token(roles, { exp: "0s" })), empty);
  assert.deepEqual(await lookup("Bearer " + await token(roles, { type: "ID" })), empty);
  assert.deepEqual(await lookup("Bearer " + await token(["preview-testers"])), noAccess);
  assert.deepEqual(await lookup("Bearer " + await token(["storage-1gb", "production-app-users"])), noAccess);
  assert.deepEqual(await lookup(memberAuthorization, [{ ...product, launch_url: "javascript:alert(1)" }]), noAccess);
  assert.deepEqual(await lookup(memberAuthorization, [
    { ...product, key: "other-app", required_roles: ["unowned-app"] }, product, product,
  ]), { signed_in: true, has_apps: true, apps: [member], by_key: { research: member } });
});
