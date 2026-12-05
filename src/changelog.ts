const CHANGELOG_FEED_URL = "https://raw.githubusercontent.com/dotcomrow/.github/main/changelog/feed.json";
const MAX_BYTES = 1_048_576;
const MAX_AGE_MS = 300_000;
const MAX_STALE_MS = 86_400_000;

const TYPE_LABELS = {
  feature: "New",
  improvement: "Improved",
  fix: "Fixed",
  security: "Security",
  performance: "Performance",
  breaking: "Breaking change",
  other: "Other",
} as const;

const FILTER_LABELS = {
  all: "All changes",
  feature: "New features",
  improvement: "Improvements",
  fix: "Fixes",
  security: "Security",
  performance: "Performance",
  breaking: "Breaking changes",
  other: "Other",
} as const;

type ChangeType = keyof typeof TYPE_LABELS;
type Change = { type_key: ChangeType; title: string; description?: string };
type Entry = {
  slug: string;
  product_key: string;
  product_label: string;
  version: string;
  title: string;
  summary: string;
  released_at: string;
  changes: Change[];
};
type Query = { type: string; product: string; q: string; page: number; limit: number };
type FeedSnapshot = { entries: Entry[]; stale: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isKnownType = (value: unknown): value is ChangeType =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(TYPE_LABELS, value);

function requiredString(value: unknown, maximumLength: number): string {
  if (
    typeof value !== "string"
    || value.length > maximumLength
    || !value.trim()
    || /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error("invalid_feed");
  }
  return value;
}

export function parseChangelogFeed(raw: unknown): Entry[] {
  if (!isRecord(raw) || raw.schema_version !== 1 || !Array.isArray(raw.entries)) {
    throw new Error("invalid_feed");
  }
  const seen = new Set<string>();
  return raw.entries.map((value): Entry => {
    if (
      !isRecord(value)
      || !Array.isArray(value.changes)
      || value.changes.length === 0
      || value.changes.length > 50
    ) {
      throw new Error("invalid_feed");
    }
    const slug = requiredString(value.slug, 140);
    const productKey = requiredString(value.product_key, 80);
    const version = requiredString(value.version, 40);
    const releasedAt = requiredString(value.released_at, 32);
    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{12}$/.test(slug)
      || seen.has(slug)
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(productKey)
      || !/^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/.test(version)
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(releasedAt)
      || !Number.isFinite(Date.parse(releasedAt))
    ) {
      throw new Error("invalid_feed");
    }
    seen.add(slug);
    return {
      slug,
      product_key: productKey,
      version,
      released_at: releasedAt,
      product_label: requiredString(value.product_label, 100),
      title: requiredString(value.title, 160),
      summary: requiredString(value.summary, 1000),
      changes: value.changes.map((change): Change => {
        if (!isRecord(change) || !isKnownType(change.type_key)) {
          throw new Error("invalid_feed");
        }
        return {
          type_key: change.type_key,
          title: requiredString(change.title, 200),
          ...(change.description === undefined
            ? {}
            : { description: requiredString(change.description, 1500) }),
        };
      }),
    };
  }).sort((left, right) => (
    Date.parse(right.released_at) - Date.parse(left.released_at)
    || left.slug.localeCompare(right.slug)
  ));
}

async function readBoundedText(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("service_unavailable");
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES) {
    throw new Error("service_unavailable");
  }
  return text;
}

export function createChangelogFeedLoader(
  fetcher: typeof fetch = (...args) => fetch(...args),
  now: () => number = Date.now,
) {
  let cached: { entries: Entry[]; fetchedAt: number } | undefined;
  let retryAfter = 0;
  return async (): Promise<FeedSnapshot> => {
    const started = now();
    if (cached && started - cached.fetchedAt < MAX_AGE_MS) {
      return { entries: cached.entries, stale: false };
    }
    if (started < retryAfter) {
      if (cached && started - cached.fetchedAt <= MAX_STALE_MS) {
        return { entries: cached.entries, stale: true };
      }
      throw new Error("service_unavailable");
    }
    try {
      const response = await fetcher(CHANGELOG_FEED_URL, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "application/json, text/plain" },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("service_unavailable");
      }
      const entries = parseChangelogFeed(JSON.parse(await readBoundedText(response)) as unknown);
      cached = { entries, fetchedAt: now() };
      retryAfter = 0;
      return { entries, stale: false };
    } catch {
      retryAfter = now() + 30_000;
      if (cached && now() - cached.fetchedAt <= MAX_STALE_MS) {
        return { entries: cached.entries, stale: true };
      }
      throw new Error("service_unavailable");
    }
  };
}

const loadChangelogFeed = createChangelogFeedLoader();

function single(value: unknown, field: string, maximumLength: number): string {
  if (value === undefined || value === null || value === "") {
    return "";
  }
  if (
    typeof value !== "string"
    || value.length > maximumLength
    || /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`invalid_${field}`);
  }
  return value.trim();
}

function integer(value: unknown, fallback: number, maximum: number, field: string): number {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`invalid_${field}`);
  }
  return parsed;
}

export function normalizeChangelogQuery(input: Record<string, unknown>): Query {
  if (Object.keys(input).some((key) => !["type", "product", "q", "page", "limit"].includes(key))) {
    throw new Error("unsupported_query_field");
  }
  const type = single(input.type, "type", 24) || "all";
  const product = single(input.product, "product", 80);
  if (type !== "all" && !isKnownType(type)) {
    throw new Error("invalid_type");
  }
  if (product && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(product)) {
    throw new Error("invalid_product");
  }
  return {
    type,
    product,
    q: single(input.q, "q", 200),
    page: integer(input.page, 1, 100_000, "page"),
    limit: integer(input.limit, 10, 50, "limit"),
  };
}

function href(query: Query, override: Partial<Query> = {}): string {
  const state = { ...query, ...override };
  const params = new URLSearchParams();
  if (state.type !== "all") params.set("type", state.type);
  if (state.product) params.set("product", state.product);
  if (state.q) params.set("q", state.q);
  if (state.page > 1) params.set("page", String(state.page));
  const encoded = params.toString();
  return `/changelog${encoded ? `?${encoded}` : ""}`;
}

const monthFormat = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function escapeTemplateText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;");
}

function release(entry: Entry, changes: Change[]) {
  return {
    slug: entry.slug,
    product_key: entry.product_key,
    product_label: escapeTemplateText(entry.product_label),
    version: entry.version,
    title: escapeTemplateText(entry.title),
    summary: escapeTemplateText(entry.summary),
    date: dateFormat.format(new Date(entry.released_at)),
    datetime: entry.released_at,
    changes: changes.map((change) => ({
      type_key: change.type_key,
      type_label: TYPE_LABELS[change.type_key],
      title: escapeTemplateText(change.title),
      ...(change.description === undefined
        ? {}
        : { description: escapeTemplateText(change.description) }),
    })),
  };
}

export function buildChangelogResult(snapshot: FeedSnapshot, query: Query, unavailable = false) {
  const products = new Map<string, string>();
  for (const entry of snapshot.entries) {
    if (!products.has(entry.product_key)) {
      products.set(entry.product_key, entry.product_label);
    }
  }
  const search = query.q.toLowerCase();
  const matches = snapshot.entries.flatMap((entry) => {
    if (query.product && query.product !== entry.product_key) return [];
    const changes = query.type === "all"
      ? entry.changes
      : entry.changes.filter((change) => change.type_key === query.type);
    if (changes.length === 0) return [];
    const text = [
      entry.title,
      entry.summary,
      entry.product_label,
      entry.version,
      ...changes.flatMap((change) => [change.title, change.description ?? ""]),
    ].join(" ").toLowerCase();
    if (search && !text.includes(search)) return [];
    return [release(entry, changes)];
  });

  const total = matches.length;
  const matchingDays = [...new Set(matches.map((item) => item.datetime.slice(0, 10)))];
  const totalDays = matchingDays.length;
  const pageCount = Math.max(1, Math.ceil(totalDays / query.limit));
  const page = Math.min(query.page, pageCount);
  const offset = (page - 1) * query.limit;
  const visibleDays = new Set(matchingDays.slice(offset, offset + query.limit));
  const items = matches.filter((item) => visibleDays.has(item.datetime.slice(0, 10)));
  const groups: { label: string; releases: typeof items }[] = [];
  for (const item of items) {
    const label = monthFormat.format(new Date(item.datetime));
    if (groups[groups.length - 1]?.label !== label) {
      groups.push({ label, releases: [] });
    }
    groups[groups.length - 1].releases.push(item);
  }

  return {
    ok: !unavailable,
    stale: snapshot.stale,
    ...(unavailable ? { error: "service_unavailable" } : {}),
    items,
    groups,
    selected: {
      type: query.type,
      product: query.product,
      q: escapeTemplateText(query.q),
    },
    has_pagination: pageCount > 1,
    filters: Object.entries(FILTER_LABELS).map(([value, label]) => ({
      value,
      label,
      href: href(query, { type: value, page: 1 }),
    })),
    products: [...products]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label) || left.value.localeCompare(right.value))
      .map((product) => ({ ...product, label: escapeTemplateText(product.label) })),
    clear_href: "/changelog",
    pagination: {
      count: items.length,
      total,
      limit: query.limit,
      offset,
      day_count: visibleDays.size,
      total_days: totalDays,
      page,
      page_count: pageCount,
      label: `Page ${page} of ${pageCount}`,
      ...(page > 1 ? { previous_href: href(query, { page: page - 1 }) } : {}),
      ...(page < pageCount ? { next_href: href(query, { page: page + 1 }) } : {}),
    },
  };
}

export function unavailableChangelogResult(input: Record<string, unknown> = {}) {
  let query: Query;
  try {
    query = normalizeChangelogQuery(input);
  } catch {
    query = normalizeChangelogQuery({});
  }
  return buildChangelogResult({ entries: [], stale: false }, query, true);
}

export async function requestChangelog(
  input: Record<string, unknown>,
  loader: () => Promise<FeedSnapshot> = loadChangelogFeed,
) {
  const query = normalizeChangelogQuery(input);
  return buildChangelogResult(await loader(), query);
}

export const changelogConstants = { feedUrl: CHANGELOG_FEED_URL };
