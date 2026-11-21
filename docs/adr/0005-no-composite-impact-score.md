# 0005 — No composite impact score; six evidence-backed dimensions

Status: Accepted

## Context
Contribution analytics commonly collapse work into one number or a leaderboard, which rewards volume (lines, commits), hides reviewing and maintenance work, and invites gaming. ShipLog's purpose is honest, explainable proof of contribution.

## Decision
- No composite score, rank, percentile, pie, radar or gauge anywhere in the product, API or OG images.
- Impact is described along six independent dimensions, each with facts, evidence links and a "How is this computed" drawer: **Footprint**, **Knowledge concentration** (framed as project risk), **Delivery**, **Collaboration**, **Durability**, **Sustainability** (METRICS §7).
- Durability (survival rate, churn, reverts) is added as the sixth dimension to keep code quality signals separate from volume.
- Tables may be sorted by one column at a time; default sorts favor delivery (merged PRs), not lines.
- Import-graph centrality weighting is deferred beyond MVP.

## Consequences
- Users compare people only on explicit, explained dimensions; reviewers and maintainers are visible.
- No single "headline" number for marketing; the proof card shows a small set of labeled facts instead.
- Knowledge concentration must never be styled or sorted as an achievement.
