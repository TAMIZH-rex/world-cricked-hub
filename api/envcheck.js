// TEMPORARY diagnostic v2 — why does the polls DB query fail?
// Returns ONLY env presence/lengths + DB error code/message (no values). Delete after use.
const { createClient } = require("@supabase/supabase-js");

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const url = process.env.SUPABASE_URL || "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const out = {
    urlPresent: !!url, urlLength: url.length,
    keyPresent: !!key, keyLength: key.length,
    apiKeyPresent: !!process.env.API_KEY,
    dnsStatus: null, restStatus: null, dbError: null, pollsRows: null,
  };
  try {
    const r = await fetch(url.replace(/\/?$/, "") + "/rest/v1/polls?select=id&limit=1", {
      headers: { apikey: key, Authorization: "Bearer " + key },
    });
    out.restStatus = r.status;
    await r.text().catch(() => "");
  } catch (e) {
    out.dnsStatus = (e.cause && e.cause.code) || e.name || "FETCH_FAILED";
  }
  try {
    const sb = createClient(url, key);
    const { data, error } = await sb.from("polls").select("id").limit(1);
    if (error) out.dbError = { message: String(error.message || "").slice(0, 180), code: error.code || null };
    else out.pollsRows = Array.isArray(data) ? data.length : null;
  } catch (e) {
    out.dbError = { message: String(e.message || "").slice(0, 180), code: "CLIENT_THROW" };
  }
  return res.status(200).json(out);
};
