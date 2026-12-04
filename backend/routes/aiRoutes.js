import { Router } from "express";
import { getHints,getSolution} from "../controllers/aiController.js";

const router = Router();

//router.post("/analyze", analyzeProblem);
router.post("/hints", getHints);       // fast: 3 short hints
router.post("/solution", getSolution); // slower: code + complexity, 
export default router;