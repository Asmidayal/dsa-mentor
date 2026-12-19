import fs from "fs"; //file reading built in module of node.js
import { fileURLToPath } from "url";
import path from "path"; //helps build file paths in a cross-platform way
const __dirname = path.dirname(fileURLToPath(import.meta.url)); //get directory name of current file  in folder.
const PATTERNS_FILE = path.join(__dirname, "patterns", "patterns.json"); //gives full path of patterns.json file in patterns folder.
const cards = JSON.parse(fs.readFileSync(PATTERNS_FILE, "utf8")); // rhs- read the file as text lhs-turns text into array of js object
//console.log(cards.length); log the length of cards array in patterns.json file

// normalise text
function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")// replace every character that is not letter or digit into single space
     .trim()
    .split(" ")
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .join(" "); 
    
}
function hasPhrase(text, phrase) {
  return ` ${normalize(text)} `.includes(` ${normalize(phrase)} `);
}

function scoreCard(card, problem) {
  const text = `${problem.title} ${problem.description}`;
  let score = 0;
  const matched = [];
  for (const signal of card.signals || []) {
    if (hasPhrase(text, signal)) {
      score++;
      matched.push(signal);
    }
  }
  return { score, matched };
}


export function retrieve(problem, k = 3) {
  return cards
    .map((card) => {
      const { score, matched } = scoreCard(card, problem);
      return { id: card.id, name: card.name, score, matched,card};
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}
//const result = retrieve({
 // title: "Longest Substring Without Repeating Characters",
 // description: "Given a string s, find the length of the longest substring without repeating characters.",
//});
//console.log(result.map((r) => `${r.id} ${r.score}`));
