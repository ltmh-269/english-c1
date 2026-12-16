// ElevateCEFR — Style Paraphraser helper (real AI paraphrasing, no API key in index.html).
//
// SET-UP (about 5 minutes, free):
// 1. dash.cloudflare.com → Workers & Pages → Create → Create Worker → name it e.g. "elevate-ai" → Deploy.
// 2. Edit code → replace everything with this file → Deploy.
// 3. Worker → Settings → Bindings → Add → Workers AI → Variable name: AI → Save.
// 4. Worker → Settings → Variables and Secrets → add (type Text):
//      ALLOWED_ORIGIN = the address of your site, e.g. https://yourname.github.io   (no slash at the end)
// 5. Copy the worker address (e.g. https://elevate-ai.yourname.workers.dev) and paste it into index.html:
//      const AI_ENDPOINT = "https://elevate-ai.yourname.workers.dev";
//
// Optional:
//   MODEL  (Text)  — a Workers AI text model to use instead of the default below.
//
// Cost: Workers AI has a free daily allowance; one paraphrase uses a tiny part of it, and repeated
// sentences are served from Cloudflare's cache for free. Workers AI does not train on your data.

const DEFAULT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8";

const SYSTEM = `You are an experienced Cambridge English and IELTS writing teacher helping a Vietnamese learner.
The learner gives you one or two English sentences. Rewrite them at two levels and explain the changes.

Rules:
- Keep the original meaning exactly. Do not add new facts, examples, opinions or hedging that is not in the original.
- B2: natural, fluent, accurate English. Replace basic words with precise vocabulary and strong collocations; fix any grammar mistakes. Similar length to the original.
- C1: clearly different from B2 — change the STRUCTURE, not just the words (for example nominalisation, a participle or relative clause, a cleft sentence, a precise linking device, or inversion ONLY if it sounds natural). Use sophisticated but natural academic vocabulary. It must read like a real high-band IELTS essay sentence: concise, not wordy, no clichés.
- Never start with empty fillers such as "From an analytical perspective", "It is worth noting that", "In today's world", "Undoubtedly".
- British spelling.
- "feedback_vi": 2–3 short sentences in natural Vietnamese: what was weak in the original and what the rewrites improve.
- "changes": 3–6 items showing the most useful upgrades: {"from": original words, "to": new words, "why_vi": short Vietnamese reason}.

Reply with JSON only, no markdown:
{"feedback_vi": "...", "b2": "...", "c1": "...", "changes": [{"from": "...", "to": "...", "why_vi": "..."}]}`;

function extractJson(text) {
  if (!text) return null;
  if (typeof text === "object") return text;
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request, env, ctx) {
    const allowed = env.ALLOWED_ORIGIN || "";
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": allowed || "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    if (allowed && origin !== allowed) return json({ error: "This helper only works on the ElevateCEFR site." }, 403);
    if (!env.AI) return json({ error: "Workers AI binding 'AI' is missing (Settings → Bindings)." }, 500);

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: "Bad request" }, 400); }
    const text = String(body.text || "").replace(/\s+/g, " ").trim();
    if (text.length < 8) return json({ error: "Please write a longer sentence." }, 400);
    if (text.length > 500) return json({ error: "Please paraphrase one or two sentences at a time (max 500 characters)." }, 400);

    const model = env.MODEL || DEFAULT_MODEL;
    const cacheKey = new Request(`https://cache.elevate/${await sha256(model + "|" + text)}`);
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) { const r = new Response(hit.body, hit); Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v)); return r; }

    let parsed = null, lastErr = "";
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      try {
        const out = await env.AI.run(model, {
          messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Sentence(s): ${text}` }],
          max_tokens: 700,
          temperature: attempt ? 0.3 : 0.5,
        });
        parsed = extractJson(out && (out.response ?? out.result ?? out));
      } catch (e) { lastErr = String(e && e.message || e); }
    }
    if (!parsed || !parsed.b2 || !parsed.c1) return json({ error: "The AI could not rewrite this sentence. Please try again." + (lastErr ? ` (${lastErr})` : "") }, 502);

    const result = {
      feedback_vi: String(parsed.feedback_vi || parsed.feedback || ""),
      b2: String(parsed.b2), c1: String(parsed.c1),
      changes: Array.isArray(parsed.changes) ? parsed.changes.slice(0, 6).map((c) => ({ from: String(c.from || ""), to: String(c.to || ""), why_vi: String(c.why_vi || c.why || "") })) : [],
    };
    const resp = json(result);
    ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=2592000" } })));
    return resp;
  },
};
