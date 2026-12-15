
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { retrieve } from "../retrieve.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROBLEMS_FILE = path.join(__dirname, "problems.json");

const problems = JSON.parse(fs.readFileSync(PROBLEMS_FILE, "utf8"));
const K = 3;
let top1 = 0;
let hitK = 0;
const failures = [];

for (const problem of problems) {
  const results = retrieve(problem, K);
  const position = results.findIndex((r) => problem.patterns.includes(r.id));

  if (position === 0) top1++;
  if (position !== -1) hitK++;

  if (position !== 0) {
    failures.push({ title: problem.title, expected: problem.patterns, got: results });
  }
}

const total = problems.length;
console.log(`Problems: ${total}`);
console.log(`Top-1 accuracy: ${((top1 / total) * 100).toFixed(1)}% (${top1}/${total})`);
console.log(`Hit@${K}: ${((hitK / total) * 100).toFixed(1)}% (${hitK}/${total})`);

if (failures.length) {
  console.log("\nNot correct at top-1:");
  for (const f of failures) {
    console.log(`\n${f.title}`);
    console.log(`  expected: ${f.expected.join(" | ")}`);
    console.log(
      `  got: ${f.got.length ? f.got.map((r) => `${r.id} (${r.score})`).join(", ") : "nothing matched"}`
    );
    if (f.got.length) console.log(`  top card matched: ${f.got[0].matched.join(", ")}`);
  }
}
//console.log(problems.length);
//console.log(retrieve(problems[0]).map((r) => r.id));