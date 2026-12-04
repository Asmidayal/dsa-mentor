
import { GoogleGenAI } from "@google/genai";

/* ---------- Prompts: split so hints come back fast ---------- */

const HINTS_PROMPT = `You are DSA Mentor, a strict interview coach.
Return ONLY valid JSON:
{"hints":[
 {"title":"Pattern","body":"high-level pattern, no code"},
 {"title":"Approach","body":"algorithm outline and data structures, no full code"},
 {"title":"Key insight","body":"the trick that unlocks it, no complete code"}
]}
Rules: exactly 3 hints, gentle to specific, 1-2 short sentences each, no code.`;

const SOLUTION_PROMPT = `You are DSA Mentor. Return ONLY valid JSON:
{"solution":{"explanation":"short walkthrough","language":"C++","code":"complete runnable C++ solution"},
 "complexity":{"time":"O(...)","space":"O(...)","explanation":"one or two sentences"}}
Keep the explanation under 5 sentences. If the statement is incomplete, assume the most standard version and say so.`;

/* ---------- Config ---------- */

// Tried in order. Different models have separate capacity, so a 503 on one
// usually does not hit the next.
const MODELS = (process.env.GEMINI_MODELS || "gemini-3.5-flash-lite")
  .split(",").map((m) => m.trim()).filter(Boolean);

const RETRIES_PER_MODEL = 2;      // 1 try + 2 retries
const REQUEST_TIMEOUT_MS = 20000; // give up on a hung call
const MAX_DESC_CHARS = 4000;      // don't send huge statements
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const cache = new Map(); // key -> { value, expires }
const inflight = new Map(); // key -> Promise (dedupes double clicks)

/* ---------- Helpers ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isRetryable(err) {
  const status = err?.status || err?.code;
  const msg = String(err?.message || "").toLowerCase();
  return (
    [429, 500, 502, 503, 504].includes(Number(status)) ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("fetch failed")
  );
}

function extractJson(text) {
  const trimmed = (text || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : trimmed;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("Gemini did not return JSON.");
  return JSON.parse(raw.slice(start, end + 1));
}

function buildUserPrompt(p) {
  return `Platform: ${p.platform}
Difficulty: ${p.difficulty || "unspecified"}
Title: ${p.title}

Problem statement:
${(p.description || "").slice(0, MAX_DESC_CHARS)}`;
}

function cacheKey(kind, p) {
  return `${kind}|${p.url || ""}|${p.title}`;
}

/* ---------- Core call with retry + model fallback ---------- */

async function callGemini(systemPrompt, userPrompt, maxOutputTokens) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    throw new Error("Missing GEMINI_API_KEY in backend/.env");
  }
  const ai = new GoogleGenAI({ apiKey });
  let lastErr;

  for (const model of MODELS) {
    for (let attempt = 0; attempt <= RETRIES_PER_MODEL; attempt++) {
      try {
        const config = {
          systemInstruction: systemPrompt,
          temperature: 0.4,
          maxOutputTokens,
          responseMimeType: "application/json",
          httpOptions: { timeout: REQUEST_TIMEOUT_MS },
        };
        // Turn off "thinking" on 2.5 Flash models: big latency win, and
        // hints/known-pattern solutions don't need it.
        if (/2\.5-flash/.test(model)) config.thinkingConfig = { thinkingBudget: 0 };

        const res = await ai.models.generateContent({ model, contents: userPrompt, config });
        return extractJson(res.text || "");
      } catch (err) {
        lastErr = err;
        console.warn(`[gemini] ${model} attempt ${attempt + 1} failed:`, err?.status || err?.message);
        if (!isRetryable(err)) throw err;           // e.g. bad key, 400 -> stop now
        if (attempt < RETRIES_PER_MODEL) {
          await sleep(600 * 2 ** attempt + Math.random() * 300); // backoff + jitter
        }
      }
    }
    // retries exhausted on this model -> fall through to next model
  }
  const e = new Error("Gemini is very busy right now. Please try again in a few seconds.");
  e.cause = lastErr;
  e.busy = true;
  throw e;
}

async function cached(kind, problem, fn) {
  const key = cacheKey(kind, problem);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (inflight.has(key)) return inflight.get(key);

  const p = fn()
    .then((value) => {
      cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ---------- Public API ---------- */

export function generateHints(problem) {
  return cached("hints", problem, async () => {
    const out = await callGemini(HINTS_PROMPT, buildUserPrompt(problem), 600);
    const hints = Array.isArray(out.hints) ? out.hints.slice(0, 3) : [];
    while (hints.length < 3) {
      hints.push({ title: `Hint ${hints.length + 1}`, body: "Think about the constraints and which pattern fits." });
    }
    return {
      hints: hints.map((h, i) => ({
        title: h.title || `Hint ${i + 1}`,
        body: h.body || h.text || String(h),
      })),
    };
  });
}

export function generateSolution(problem) {
  return cached("solution", problem, async () => {
    const out = await callGemini(SOLUTION_PROMPT, buildUserPrompt(problem), 2000);
    return {
      solution: {
        explanation: out.solution?.explanation || "",
        language: out.solution?.language || "C++",
        code: out.solution?.code || "",
      },
      complexity: {
        time: out.complexity?.time || "O(n)",
        space: out.complexity?.space || "O(1)",
        explanation: out.complexity?.explanation || "",
      },
    };
  });
}