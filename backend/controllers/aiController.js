
import { generateHints, generateSolution } from "../services/geminiServices.js";

function readProblem(req) {
  const { title, description, platform, url, difficulty } = req.body || {};
  if (!title && !description) return null;
  return {
    title: title || "Untitled problem",
    description: description || "",
    platform: platform || "Unknown",
    url: url || "",
    difficulty: difficulty || "",
  };
}

const handler = (fn) => async (req, res) => {
  const problem = readProblem(req);
  if (!problem) {
    return res.status(400).json({ error: "A problem title or description is required." });
  }
  try {
    return res.json(await fn(problem));
  } catch (error) {
    console.error("AI request failed:", error?.cause || error);
    return res.status(error.busy ? 503 : 500).json({
      error: error.busy ? error.message : "Failed to generate help. Please try again.",
    });
  }
};

export const getHints = handler(generateHints);
export const getSolution = handler(generateSolution);