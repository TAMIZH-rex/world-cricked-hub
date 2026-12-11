// api/match.js — Vercel serverless route: /api/match?id=<matchId>
// Full scorecard for one match (batting/bowling per innings).
// match_scorecard costs ~10 upstream hits/call, so responses are cached
// hard in lib/cricapi.js (live 5 min, finished 24h) + CDN rules below.

require("dotenv").config();
const { fetchMatchScorecard } = require("../lib/cricapi");

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") {
    return res.status(405).json({ status: "error", error: "Method not allowed" });
  }

  try {
    const id = req.query && req.query.id;
    const payload = await fetchMatchScorecard(id);
    const ended = !!(payload.data && payload.data.matchEnded);
    res.setHeader(
      "Cache-Control",
      ended
        ? "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800"
        : "public, max-age=0, s-maxage=300, stale-while-revalidate=900"
    );
    return res.status(200).json({
      status: "success",
      data: payload.data,
      info: {
        cached: !!(payload._cache && payload._cache.hit),
        stale: !!(payload._cache && payload._cache.stale),
        ended,
      },
    });
  } catch (error) {
    console.error("Error fetching scorecard:", error);
    return res
      .status(error.statusCode || 502)
      .json({ status: "error", error: "Failed to fetch scorecard" });
  }
};
