
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { retrieve } from "../retrieve.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROBLEMS_FILE = path.join(__dirname, "problems.json");

const problems = JSON.parse(fs.readFileSync(PROBLEMS_FILE, "utf8"));

console.log(problems.length);
console.log(retrieve(problems[0]).map((r) => r.id));