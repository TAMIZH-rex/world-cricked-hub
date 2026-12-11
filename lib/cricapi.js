// lib/cricapi.js — Shared CricketData (CricAPI) client with quota-saving cache.
// SERVER-SIDE ONLY: uses process.env.API_KEY, never exposed to the browser.
// Free tier = 100 hits/day, so match-list pages are cached for 1 HOUR
// (override with MATCH_CACHE_TTL_MS) — one refresh per hour saves the quota.
// Scorecards are fresher: live 5 min, finished 24h (see fetchMatchScorecard).
// Concurrent requests share one fetch,
// and a failed refresh falls back to the last good (stale) response.

const CACHE_TTL_MS =
  parseInt(process.env.MATCH_CACHE_TTL_MS || "", 10) || 60 * 60 * 1000; // 1 hour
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

// ---- Scorecard (one match, full batting/bowling) ----
// NOTE: match_scorecard costs ~10 upstream hits per call on the free tier,
// so caching here is strict: live matches 5 min, finished matches 24h
// (immutable), concurrent clicks deduped, stale fallback on error.
const SCORECARD_URL = "https://api.cricapi.com/v1/match_scorecard";
const LIVE_SCORECARD_TTL_MS = 5 * 60 * 1000;
const ENDED_SCORECARD_TTL_MS = 24 * 60 * 60 * 1000;
const scorecardCache = new Map(); // id -> { at, ended, payload }
const scorecardInflight = new Map();

function scorecardTtl(ended) {
  return ended ? ENDED_SCORECARD_TTL_MS : LIVE_SCORECARD_TTL_MS;
}

async function fetchScorecardUpstream(id) {
  const apiKey = process.env.API_KEY;
  if (!apiKey) {
    const err = new Error("API_KEY environment variable is not configured");
    err.statusCode = 500;
    throw err;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(
      `${SCORECARD_URL}?apikey=${encodeURIComponent(apiKey)}&id=${encodeURIComponent(id)}`,
      { signal: controller.signal }
    );
    if (!response.ok) {
      const err = new Error(`Upstream cricket API HTTP ${response.status}`);
      err.statusCode = 502;
      throw err;
    }
    const data = await response.json();
    if (data.status !== "success" || !data.data || typeof data.data !== "object") {
      const err = new Error("Upstream cricket API returned an error");
      err.statusCode = 502;
      throw err;
    }
    // Whitelist fields only — never forward the upstream "apikey" echo.
    const d = data.data;
    return {
      status: "success",
      data: {
        id: d.id, name: d.name, status: d.status, venue: d.venue, date: d.date,
        dateTimeGMT: d.dateTimeGMT, teams: d.teams, teamInfo: d.teamInfo,
        score: d.score, tossWinner: d.tossWinner, tossChoice: d.tossChoice,
        matchStarted: d.matchStarted, matchEnded: d.matchEnded,
        scorecard: Array.isArray(d.scorecard) ? d.scorecard : [],
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchMatchScorecard(id) {
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(String(id))) {
    const err = new Error("Invalid match id");
    err.statusCode = 400;
    throw err;
  }
  const key = String(id);
  const cached = scorecardCache.get(key);
  if (cached && Date.now() - cached.at < scorecardTtl(cached.ended)) {
    return { ...cached.payload, _cache: { hit: true, stale: false } };
  }
  if (scorecardInflight.has(key)) return scorecardInflight.get(key);

  const promise = (async () => {
    try {
      const payload = await fetchScorecardUpstream(key);
      const ended = !!payload.data.matchEnded;
      scorecardCache.set(key, { at: Date.now(), ended, payload });
      return { ...payload, _cache: { hit: false, stale: false } };
    } catch (err) {
      const stale = scorecardCache.get(key);
      if (stale) {
        console.error("Scorecard refresh failed, serving stale cache:", err.message);
        return { ...stale.payload, _cache: { hit: true, stale: true } };
      }
      throw err;
    } finally {
      scorecardInflight.delete(key);
    }
  })();

  scorecardInflight.set(key, promise);
  return promise;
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

module.exports = { fetchCurrentMatches, fetchAllCurrentMatches, fetchMatchScorecard, filterMatches, CACHE_TTL_MS };
