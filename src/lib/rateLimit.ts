import { getCloudflareContext } from "@opennextjs/cloudflare";

const LIMIT = 100;
const WINDOW_MS = 24 * 60 * 60 * 1000;

type Entry = { count: number; reset: number };
type Kv = {
  get(key: string, type: "json"): Promise<Entry | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
};

// Allows LIMIT messages per client IP in a 24-hour window; count=false only checks.
export async function rateLimit(req: Request, count: boolean): Promise<Response | null> {
  const ip = req.headers.get("cf-connecting-ip");
  if (!ip) return null;
  try {
    const kv = (getCloudflareContext().env as { RATE_LIMIT?: Kv }).RATE_LIMIT;
    if (!kv) return null;
    const key = `ip:${ip}`;
    const now = Date.now();
    const saved = await kv.get(key, "json");
    const entry = saved && saved.reset > now ? saved : { count: 0, reset: now + WINDOW_MS };
    if (entry.count >= LIMIT) {
      const wait = Math.ceil((entry.reset - now) / 1000);
      const hours = Math.max(1, Math.ceil(wait / 3600));
      return Response.json(
        { error: `Daily limit reached: ${LIMIT} messages per 24 hours. Try again in about ${hours} hour${hours > 1 ? "s" : ""}.` },
        { status: 429, headers: { "Retry-After": String(wait) } }
      );
    }
    if (count) {
      entry.count += 1;
      const ttl = Math.max(60, Math.ceil((entry.reset - now) / 1000));
      await kv.put(key, JSON.stringify(entry), { expirationTtl: ttl });
    }
  } catch {
    return null;
  }
  return null;
}
