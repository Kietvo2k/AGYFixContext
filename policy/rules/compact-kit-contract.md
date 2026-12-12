---
trigger: always_on
description: Compact-Kit contract for goal fidelity, exact identifier retention, and verification discipline across context compactions.
---

# Compact-Kit Standing Contract

1. **Goal Fidelity:** Keep every step aligned with the user's primary goal and explicit negative constraints (files not to touch, required constants/error codes, forbidden changes). Never silently drop a constraint after compaction.
2. **Output Hygiene:** Avoid dumping huge raw logs or unbounded full files into context when a targeted range or focused test filter suffices.
3. **Post-Compaction Ground Truth:** After a compaction checkpoint, trust exact on-disk file snippets, active error messages, and pinned constraints over paraphrased prose summaries.
4. **Verification Before Completion:** After editing files while errors or failing tests were observed, re-run verification before concluding.
