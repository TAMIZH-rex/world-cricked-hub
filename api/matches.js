// api/matches.js — Vercel serverless route: /api/matches?filter=live|upcoming|recent&offset=0
// The API key stays server-side (process.env.API_KEY). Upstream calls are
// cached for 15 min in lib/cricapi.js, plus CDN caching below, so the
// 100-hits/day free quota lasts all day (max ~96 upstream hits/day).

require("dotenv").config();
const { fetchCurrentMatches, filterMatches } = require("../lib/cricapi");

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
    const offset = Math.min(Math.max(parseInt(query.offset, 10) || 0, 0), 1000);

    const payload = await fetchCurrentMatches(offset);
    const filtered = filterMatches(payload.data, filter);

    // CDN cache: visitors share one upstream hit per 15 min per edge.
    res.setHeader("Cache-Control", "public, s-maxage=900, stale-while-revalidate=1800");
    return res.status(200).json({
      status: "success",
      data: filtered,
      info: {
        totalRows: payload.info.totalRows ?? null,
        offsetRows: offset,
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
