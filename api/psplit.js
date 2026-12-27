// Playa del Carmen bill split (phone page). Every saved choice is one small JSON document,
// kept as a field of one Redis hash, so two people editing different expenses
// never overwrite each other. No logins: anyone with the link can edit.
// The first load copies the starting data from tsplit-seed.json, once.
// Each change is logged so the page can offer "Undo last change".
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = "tulum:psplit";
const LOG = "tulum:psplit:log";
const SEEDED = "tulum:psplit:seeded";
const MAXDOC = 20000;
const seed = require("./psplit-seed.json");

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`Redis ${r.status}`);
  return (await r.json()).result;
}

const okPath = (p) => typeof p === "string" && /^(bills|assign|extra|config)\/[A-Za-z0-9_-]{1,64}$/.test(p);

async function ensureSeeded() {
  // SET NX makes sure only the very first request copies the seed in
  const first = await redis(["SET", SEEDED, "1", "NX"]);
  if (first !== "OK") return;
  const args = ["HSET", KEY];
  for (const [p, d] of Object.entries(seed)) if (okPath(p)) args.push(p, JSON.stringify(d));
  if (args.length > 2) await redis(args);
}

async function readAll() {
  const flat = (await redis(["HGETALL", KEY])) || [];
  const docs = {};
  for (let i = 0; i < flat.length; i += 2) {
    try { docs[flat[i]] = JSON.parse(flat[i + 1]); } catch (e) {}
  }
  const changes = (await redis(["LLEN", LOG])) || 0;
  return { docs, changes };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!URL_ || !TOKEN) return res.status(500).json({ error: "Storage not connected" });
  try {
    await ensureSeeded();
    if (req.method === "GET") return res.status(200).json(await readAll());
    if (req.method === "POST") {
      const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      if (b.op === "undo") {
        const raw = await redis(["LPOP", LOG]);
        if (!raw) return res.status(200).json({ ok: false, error: "Nothing to undo" });
        const e = JSON.parse(raw);
        if (okPath(e.p)) {
          if (e.b == null) await redis(["HDEL", KEY, e.p]);
          else await redis(["HSET", KEY, e.p, e.b]);
        }
        return res.status(200).json({ ok: true, undone: e.p, ...(await readAll()) });
      }
      if (!okPath(b.path)) return res.status(400).json({ error: "Bad path" });
      const before = await redis(["HGET", KEY, b.path]);
      if (b.op === "del") {
        await redis(["HDEL", KEY, b.path]);
      } else if (b.op === "set") {
        if (!b.data || typeof b.data !== "object" || Array.isArray(b.data)) return res.status(400).json({ error: "Bad data" });
        const s = JSON.stringify(b.data);
        if (s.length > MAXDOC) return res.status(400).json({ error: "Too large" });
        if (s === before) return res.status(200).json({ ok: true });
        await redis(["HSET", KEY, b.path, s]);
      } else return res.status(400).json({ error: "Unknown op" });
      await redis(["LPUSH", LOG, JSON.stringify({ p: b.path, b: before, at: Date.now() })]);
      await redis(["LTRIM", LOG, "0", "299"]);
      return res.status(200).json({ ok: true });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: "Storage error" });
  }
};
