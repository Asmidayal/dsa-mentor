import { GoogleGenAI } from "@google/genai";
import { cacheGet, cacheSet } from "./redisClient.js";
import { buildKey } from "./cacheKey.js";
import { retrieve } from "../rag/retrieve.js";
/* ---------- Prompts: split so hints come back fast ---------- */

const HINTS_PROMPT = `You are DSA Mentor, a strict interview coach.
Return ONLY valid JSON:
{"pattern":"id of the reference pattern you based the hints on, or \\"none\\"",
"hints":[
{"title":"What to notice","body":"..."},
 {"title":"Technique","body":"..."},
 {"title":"Approach","body":"..."}
 Hint 1 (What to notice): 1-2 sentences pointing the learner at something to notice in the problem, such as a property of the input or a constraint. Do NOT name any algorithm, technique, pattern or data structure.
Hint 2 (Technique): name the technique or pattern and explain it in one line. No code and no algorithm steps.
Hint 3 (Approach): outline the approach in 3-5 short numbered steps, each on its own line separated by "\\n" (like "1. ...\\n2. ..."). Name the key data structure and state the key insight. No code.
]}
If reference patterns are provided, base the hints on the one that best fits this problem and ignore the rest. If none fits, use your own judgment and set "pattern" to "none". Even when a reference pattern is given, Hint 1 must never name it or any technique.
Rules: exactly 3 hints, gentle to specific, 1-2 short sentences each, no code.`;

const SOLUTION_PROMPT = `You are DSA Mentor. Return ONLY valid JSON:
{"solution":{"explanation":"short walkthrough","language":"C++","code":"complete runnable C++ solution"},
 "complexity":{"time":"O(...)","space":"O(...)","explanation":"one or two sentences"}}
 If a reference pattern is provided and it fits this problem, use that approach and mention its pitfalls where relevant. Otherwise use the standard best approach.
Keep the explanation under 5 sentences. If the statement is incomplete, assume the most standard version and say so.`;

/* ---------- Config ---------- */

// Tried in order. Different models have separate capacity, so a 503 on one
// usually does not hit the next.
const MODELS = (process.env.GEMINI_MODELS || "gemini-3.5-flash-lite")
  .split(",").map((m) => m.trim()).filter(Boolean);

const RETRIES_PER_MODEL = 2;      // 1 try + 2 retries
const REQUEST_TIMEOUT_MS = 20000; // give up on a hung call
const MAX_DESC_CHARS = 4000;      // don't send huge statements
const TTL_SECONDS = { hints: 7 * 86400, solution: 30 * 86400 };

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
  const key = buildKey(kind, problem);

  const hit = await cacheGet(key); // Redis; any failure counts as a miss
  if (hit) return hit;

  if (inflight.has(key)) return inflight.get(key); // same-process dedupe

  const p = fn()
    .then(async (value) => {
      await cacheSet(key, value, TTL_SECONDS[kind]);
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ---------- Public API ---------- */
// Turns the retrieved cards into a text block for the prompt.
function buildPatternContext(matches) {
  if (!matches.length) return "";
  const blocks = matches.map((m, i) => {
    const c = m.card;
    return `Reference pattern ${i + 1} (id: ${c.id}) - ${c.name}
Things to notice: ${(c.noticeHints || []).join(" ")}
Key insight: ${c.keyInsight || ""}
Data structures: ${(c.dataStructures || []).join(", ")}
Typical steps: ${(c.steps || []).join(" ")};
 Common pitfalls: ${(c.pitfalls || []).join(" ")}`;
  });
  return `\n\nReference patterns:\n${blocks.join("\n\n")}`;
}

export function generateHints(problem) {
  return cached("hints", problem, async () => {
    // Retrieval must never break hints: if it fails, fall back to the plain prompt.
    let matches = [];
    try {
      matches = retrieve(problem, 3);
    } catch (err) {
      console.warn("[rag] retrieval failed:", err?.message);
    }

    const userPrompt = buildUserPrompt(problem) + buildPatternContext(matches);
    const out = await callGemini(HINTS_PROMPT, userPrompt, 800);
    const hints = Array.isArray(out.hints) ? out.hints.slice(0, 3) : [];
    // Don't pad with filler: it would be cached for days. Fail so the user can retry.
    if (hints.length < 3) throw new Error("Model returned fewer than 3 hints.");

    // The pattern the model says it used, else the retriever's top match, else none.
    const chosen = matches.find((m) => m.id === out.pattern) || matches[0];
    return {
      pattern: chosen ? chosen.name : null,
      hints: hints.map((h, i) => ({
        title: h.title || `Hint ${i + 1}`,
        body: h.body || h.text || String(h),
      })),
    };
  });
 // return cached("hints", problem, async () => {
   // const out = await callGemini(HINTS_PROMPT, buildUserPrompt(problem), 600);
   // const hints = Array.isArray(out.hints) ? out.hints.slice(0, 3) : [];
    // Don't pad with filler: it would be cached for days. Fail so the user can retry.
   // if (hints.length < 3) throw new Error("Model returned fewer than 3 hints.");
    //return {
     //hints: hints.map((h, i) => ({
      //  title: h.title || `Hint ${i + 1}`,
       // body: h.body || h.text || String(h),
     // })),
   // };
  //});
}

export function generateSolution(problem) {
  return cached("solution", problem, async () => {
    let matches = [];
try {
  matches = retrieve(problem, 1); // the solution only needs the best-fitting pattern
} catch (err) {
  console.warn("[rag] retrieval failed:", err?.message);
}
const userPrompt = buildUserPrompt(problem) + buildPatternContext(matches);
const out = await callGemini(SOLUTION_PROMPT, userPrompt, 2000);
  //  const out = await callGemini(SOLUTION_PROMPT, buildUserPrompt(problem), 2000);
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