// Receipt photos for the trip splitter. The page shrinks each photo to a small JPEG
// before upload; it's kept in Redis next to the expenses.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const RKEY = (id) => `tulum:receipt:${id}`;
const MAX = 700 * 1024; // base64 characters

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`Redis ${r.status}`);
  return (await r.json()).result;
}
const okId = (v) => (typeof v === "string" && /^[a-z0-9]{6,32}$/.test(v) ? v : null);

module.exports = async function handler(req, res) {
  if (!URL_ || !TOKEN) return res.status(500).json({ error: "Storage not connected" });
  try {
    if (req.method === "GET") {
      const id = okId(req.query && req.query.id);
      if (!id) return res.status(400).json({ error: "Bad id" });
      const data = await redis(["GET", RKEY(id)]);
      if (!data) return res.status(404).json({ error: "No receipt" });
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=300");
      return res.status(200).send(Buffer.from(data, "base64"));
    }
    if (req.method === "POST") {
      const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      const id = okId(b.id);
      if (!id) return res.status(400).json({ error: "Bad id" });
      if (b.remove === true) {
        await redis(["DEL", RKEY(id)]);
        return res.status(200).json({ ok: true });
      }
      const data = typeof b.data === "string" ? b.data.replace(/^data:image\/jpeg;base64,/, "") : "";
      if (!data || data.length > MAX || !/^[A-Za-z0-9+/=]+$/.test(data)) {
        return res.status(400).json({ error: "Photo missing or too large" });
      }
      await redis(["SET", RKEY(id), data]);
      return res.status(200).json({ ok: true });
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: "Storage error" });
  }
};
