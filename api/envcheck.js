// TEMPORARY diagnostic — check which env vars exist in this deployment.
// Returns ONLY booleans/lengths/categories, never values. Delete after use.
const { createClient } = require("@supabase/supabase-js");

function info(key) {
  const v = process.env[key];
  return { present: !!v, length: v ? v.length : 0 };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const url = process.env.SUPABASE_URL || "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  let urlValid = false, urlHttps = false, urlIsSupabaseHost = false;
  try {
    const u = new URL(url);
    urlValid = true;
    urlHttps = u.protocol === "https:";
    urlIsSupabaseHost = u.hostname.endsWith(".supabase.co");
  } catch (e) { /* invalid */ }

  const out = {
    API_KEY: info("API_KEY"),
    SUPABASE_URL: { ...info("SUPABASE_URL"), validUrl: urlValid, https: urlHttps, supabaseHost: urlIsSupabaseHost },
    SUPABASE_SERVICE_ROLE_KEY: info("SUPABASE_SERVICE_ROLE_KEY"),
    clientError: null,
    dbReachable: null,
    dbError: null,
  };

  try {
    const sb = createClient(url, key); // same call api/polls.js makes at import time
    const { error } = await sb.from("polls").select("id").limit(1);
    out.dbReachable = !error;
    out.dbError = error ? String(error.message || error).slice(0, 120) : null;
  } catch (e) {
    const m = String(e.message || "");
    out.clientError = m.includes("supabaseUrl is required") ? "URL_MISSING"
      : m.includes("supabaseKey") ? "KEY_MISSING"
      : m.includes("Invalid supabaseUrl") ? "URL_INVALID_FORMAT"
      : "OTHER";
  }
  return res.status(200).json(out);
};
