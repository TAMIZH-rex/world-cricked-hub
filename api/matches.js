// api/matches.js — Vercel serverless route: /api/matches?filter=live|upcoming|recent
// Default (no offset) aggregates ALL currentMatches pages (international,
// domestic, women's, U19...) via lib/cricapi. ?offset=N fetches one page only.
// The API key stays server-side. Upstream pages are cached 1 hour per page
// plus CDN caching below; if the free quota is ever exhausted, the last good
// data is served stale instead of erroring.

require("dotenv").config();
const { fetchCurrentMatches, fetchAllCurrentMatches, filterMatches } = require("../lib/cricapi");

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") {
    return res.status(405).json({ status: "error", error: "Method not allowed" });
  }

  try {
    const query = req.query || {};
    const filter = typeof query.filter === "string" ? query.filter : undefined;
    const aggregate = query.offset === undefined;
    const offset = Math.min(Math.max(parseInt(query.offset, 10) || 0, 0), 1000);

    const payload = aggregate ? await fetchAllCurrentMatches() : await fetchCurrentMatches(offset);
    const filtered = filterMatches(payload.data, filter);

    // Short CDN TTL (1 min): browsers always revalidate, edges refresh often.
    // Upstream quota is still protected by the 15-min server cache in lib/cricapi.js.
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=900");
    return res.status(200).json({
      status: "success",
      data: filtered,
      info: {
        totalRows: payload.info.totalRows ?? null,
        offsetRows: aggregate ? 0 : offset,
        pagesFetched: payload.info.pagesFetched ?? 1,
        aggregated: aggregate,
        filter: filter || "all",
        count: filtered.length,
        cached: !!(payload._cache && payload._cache.hit),
        stale: !!(payload._cache && payload._cache.stale),
      },
    });
  } catch (error) {
    console.error("Error fetching cricket data:", error);
    return res
      .status(error.statusCode || 502)
      .json({ status: "error", error: "Failed to fetch cricket data" });
  }
};
