// lib/cricapi.js — Shared CricketData (CricAPI) client with quota-saving cache.
// SERVER-SIDE ONLY: uses process.env.API_KEY, never exposed to the browser.
// Free tier = 100 hits/day, so upstream responses are cached for 15 minutes
// (override with MATCH_CACHE_TTL_MS). Concurrent requests share one fetch,
// and a failed refresh falls back to the last good (stale) response.

const CACHE_TTL_MS =
  parseInt(process.env.MATCH_CACHE_TTL_MS || "", 10) || 15 * 60 * 1000;
const UPSTREAM_URL = "https://api.cricapi.com/v1/currentMatches";

const cache = new Map(); // offset -> { at, payload }
const inflight = new Map(); // offset -> Promise<payload>

async function fetchUpstream(offset) {
  const apiKey = process.env.API_KEY;
  if (!apiKey) {
    const err = new Error("API_KEY environment variable is not configured");
    err.statusCode = 500;
    throw err;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(
      `${UPSTREAM_URL}?apikey=${encodeURIComponent(apiKey)}&offset=${offset}`,
      { signal: controller.signal }
    );
    if (!response.ok) {
      const err = new Error(`Upstream cricket API HTTP ${response.status}`);
      err.statusCode = 502;
      throw err;
    }
    const data = await response.json();
    if (data.status !== "success" || !Array.isArray(data.data)) {
      const err = new Error("Upstream cricket API returned an error");
      err.statusCode = 502;
      throw err;
    }
    return { status: data.status, info: data.info || {}, data: data.data };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchCurrentMatches(offset = 0, { force = false } = {}) {
  const key = String(offset);
  const cached = cache.get(key);

  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { ...cached.payload, _cache: { hit: true, stale: false } };
  }
  if (inflight.has(key)) return inflight.get(key);

  const promise = (async () => {
    try {
      const payload = await fetchUpstream(offset);
      cache.set(key, { at: Date.now(), payload });
      return { ...payload, _cache: { hit: false, stale: false } };
    } catch (err) {
      // Quota/API down: serve last good data instead of breaking the page.
      const stale = cache.get(key);
      if (stale) {
        console.error("CricAPI refresh failed, serving stale cache:", err.message);
        return { ...stale.payload, _cache: { hit: true, stale: true } };
      }
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, promise);
  return promise;
}

// Aggregate ALL currentMatches pages (25/page) so multi-day matches that
// sink to later pages (e.g. a Women's Test starting days ago) are included.
// Pages are fetched in parallel and each reuses the per-offset 15-min cache
// above, so one aggregate refresh costs at most one upstream hit per page
// (~3-4/daypart at low traffic; CDN caching in the routes multiplies the
// saving). Capped at 4 pages (100 matches) to protect the 100/day quota.
const PAGE_SIZE = 25;
const MAX_OFFSET = 75;

async function fetchAllCurrentMatches() {
  const first = await fetchCurrentMatches(0);
  const total = parseInt(first.info && first.info.totalRows, 10) || first.data.length;
  const offsets = [];
  for (let o = PAGE_SIZE; o < total && o <= MAX_OFFSET; o += PAGE_SIZE) offsets.push(o);

  const rest = await Promise.all(
    offsets.map((o) => fetchCurrentMatches(o).catch(() => null))
  );

  const seen = new Set();
  const all = [];
  let anyStale = !!(first._cache && first._cache.stale);
  let allCached = !!(first._cache && first._cache.hit);
  for (const page of [first, ...rest]) {
    if (!page) continue;
    if (page._cache && page._cache.stale) anyStale = true;
    if (!page._cache || !page._cache.hit) allCached = false;
    for (const m of page.data || []) {
      if (m && m.id) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
      }
      all.push(m);
    }
  }

  return {
    status: "success",
    info: { ...(first.info || {}), totalRows: total, pagesFetched: 1 + offsets.length },
    data: all,
    _cache: { hit: allCached, stale: anyStale },
  };
}

function byDateTime(a, b) {
  return new Date(a.dateTimeGMT || a.date || 0) - new Date(b.dateTimeGMT || b.date || 0);
}

function filterMatches(matches, filter) {
  const all = Array.isArray(matches) ? matches : [];
  switch (filter) {
    case "live":
      return all.filter((m) => m.matchStarted && !m.matchEnded);
    case "upcoming":
      return all.filter((m) => !m.matchStarted && !m.matchEnded).sort(byDateTime);
    case "recent":
      return all.filter((m) => m.matchEnded).sort((a, b) => byDateTime(b, a));
    default:
      return [...all].sort((a, b) => byDateTime(b, a));
  }
}

module.exports = { fetchCurrentMatches, fetchAllCurrentMatches, filterMatches, CACHE_TTL_MS };
