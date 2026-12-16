// Shared expenses for the trip splitter, stored in the same Upstash Redis as the votes.
// One hash field per expense, so two people adding at once never overwrite each other.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = "tulum:split";
const META = "tulum:split:meta";

const PEOPLE = ["Shashank", "Suvidha", "Kavya", "Kunal", "PJ", "Meghana", "Param", "Prateek", "Prerna", "Sunaina"];
const SPLIT = [...PEOPLE, "Kids"];
const CATS = ["Food", "Drinks", "Stay", "Transport", "Activities", "Groceries", "Other"];

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`Redis ${r.status}`);
  return (await r.json()).result;
}

const num = (v, lo, hi) => (typeof v === "number" && isFinite(v) && v >= lo && v <= hi ? Math.round(v * 100) / 100 : null);
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const okId = (v) => (typeof v === "string" && /^[a-z0-9]{6,32}$/.test(v) ? v : null);

function clean(e) {
  if (!e || typeof e !== "object") return null;
  const id = okId(e.id);
  const amt = num(e.amt, 0.01, 10000000);
  const cur = e.cur === "MXN" ? "MXN" : e.cur === "USD" ? "USD" : null;
  const rate = num(e.rate, 1, 100);
  if (!id || !amt || !cur || !rate) return null;
  const base = { id, amt, cur, rate, day: str(e.day, 10), at: str(e.at, 30) || new Date().toISOString(), who: PEOPLE.includes(e.who) ? e.who : "" };
  if (e.type === "pay") {
    if (!PEOPLE.includes(e.from) || !PEOPLE.includes(e.to) || e.from === e.to) return null;
    return { ...base, type: "pay", from: e.from, to: e.to };
  }
  const d = str(e.d, 60);
  if (!d || !PEOPLE.includes(e.by)) return null;
  const mode = ["eq", "amt", "sh"].includes(e.mode) ? e.mode : null;
  if (!mode || !e.parts || typeof e.parts !== "object") return null;
  const parts = {};
  for (const [p, v] of Object.entries(e.parts)) {
    const n = num(v, 0, 10000000);
    if (SPLIT.includes(p) && n) parts[p] = n;
  }
  if (!Object.keys(parts).length) return null;
  return {
    ...base, d, by: e.by, mode, parts,
    cat: CATS.includes(e.cat) ? e.cat : "Other",
    tip: num(e.tip, 0, 50) || 0,
    receipt: e.receipt === true,
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!URL_ || !TOKEN) return res.status(500).json({ error: "Storage not connected" });
  try {
    if (req.method === "GET") {
      const [flat, meta] = await Promise.all([redis(["HGETALL", KEY]), redis(["GET", META])]);
      const ex = [];
      for (let i = 0; i < (flat || []).length; i += 2) {
        try { ex.push(JSON.parse(flat[i + 1])); } catch (e) {}
      }
      let m = {};
      try { m = JSON.parse(meta || "{}") || {}; } catch (e) {}
      return res.status(200).json({ ex, rate: m.rate || 17.5 });
    }
    if (req.method === "POST") {
      const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      if (b.op === "put") {
        const e = clean(b.ex);
        if (!e) return res.status(400).json({ error: "Bad expense" });
        await redis(["HSET", KEY, e.id, JSON.stringify(e)]);
        return res.status(200).json({ ok: true, ex: e });
      }
      if (b.op === "del") {
        const id = okId(b.id);
        if (!id) return res.status(400).json({ error: "Bad id" });
        await redis(["HDEL", KEY, id]);
        return res.status(200).json({ ok: true });
      }
      if (b.op === "rate") {
        const rate = num(b.rate, 1, 100);
        if (!rate) return res.status(400).json({ error: "Bad rate" });
        await redis(["SET", META, JSON.stringify({ rate })]);
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ error: "Unknown op" });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: "Storage error" });
  }
};
