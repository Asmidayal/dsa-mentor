import crypto from "crypto";

const PROMPT_VERSION = "v1"; // bump when you change a prompt, old entries are then ignored

function slugFromUrl(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const i = parts.indexOf("problems");
    return i !== -1 && parts[i + 1] ? parts[i + 1].toLowerCase() : null;
  } catch {
    return null;
  }
}

export function buildKey(kind, p) {
  const platform = (p.platform || "unknown").toLowerCase();
  const slug =
    slugFromUrl(p.url) ||
    crypto
      .createHash("sha256")
      .update(`${p.title}|${(p.description || "").slice(0, 500)}`.toLowerCase())
      .digest("hex")
      .slice(0, 16);
  return `dsa:${PROMPT_VERSION}:${kind}:${platform}:${slug}`;
}