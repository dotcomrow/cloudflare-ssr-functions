import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { asBearerAuthorization, asNonEmptyString, isRecord, type RuntimeHandler } from "./contracts";

const issuer = "https://auth.suncoast.systems/realms/external";
const keys = createRemoteJWKSet(new URL(issuer + "/protocol/openid-connect/certs"), {
  timeoutDuration: 2000,
});
const appKeyPattern = /^[a-z][a-z0-9-]{0,62}$/;

function roleSet(...claims: unknown[]): Set<string> {
  return new Set(claims.flatMap((value) => Array.isArray(value)
    ? value.flatMap((role) => {
        const text = asNonEmptyString(role);
        return text ? [text.toLowerCase()] : [];
      })
    : []));
}

export function createMemberAppsHandler(getKey: JWTVerifyGetKey = keys): RuntimeHandler {
  return async ({ request }) => {
    const empty = { signed_in: false, has_apps: false, apps: [], by_key: {} };
    const authorization = asBearerAuthorization(request.context.authorization);
    if (!authorization || authorization.length > 8192 || request.context.siteKey !== "external") {
      return empty;
    }

    const result = await jwtVerify(authorization.replace(/^Bearer\s+/i, ""), getKey, {
      issuer,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub", "azp", "typ"],
    }).catch(() => undefined);
    const claims = result?.payload;
    if (!claims || claims.azp !== "auth-gateway-public" || claims.typ !== "Bearer") return empty;

    const roles = roleSet(claims.suncoast_roles, claims.suncoastRoles,
      isRecord(claims.suncoast) ? claims.suncoast.roles : undefined);
    const apps: { key: string; label: string; href: string }[] = [];
    const seen = new Set<string>();
    const configuredApps = request.functionConfig.apps;
    if (Array.isArray(configuredApps)) {
      for (const row of configuredApps.slice(0, 50)) {
        if (!isRecord(row)) continue;
        const key = asNonEmptyString(row.key);
        const label = asNonEmptyString(row.label);
        const href = asNonEmptyString(row.launch_url);
        if (!key || !appKeyPattern.test(key) || seen.has(key) || !label || label.length > 100
          || !href || href.length > 2048) continue;

        const required = roleSet(row.required_roles);
        const optional = roleSet(row.any_of_roles);
        if (!required.size || ![...required].every((role) => roles.has(role))
          || (row.any_of_roles !== undefined && ![...optional].some((role) => roles.has(role)))) continue;

        let url: URL;
        try {
          url = new URL(href);
        } catch {
          continue;
        }
        if (url.protocol !== "https:" || url.username || url.password) continue;
        seen.add(key);
        apps.push({ key, label, href: url.href });
      }
    }

    return {
      signed_in: true,
      has_apps: apps.length > 0,
      apps,
      by_key: Object.fromEntries(apps.map((app) => [app.key, app])),
    };
  };
}
