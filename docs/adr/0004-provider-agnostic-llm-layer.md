# 0004 — Provider-agnostic LLM layer (Anthropic or Gemini, optional)

Status: Accepted

## Context
Generated PR summaries, cluster names and person narratives improve "what did they build", but operators may have an Anthropic key, a Gemini key, or none. Output must be structured, cheap at volume (one summary per merged PR), and safe against prompt injection from PR text.

## Decision
- A single `LlmProvider` interface with `generateObject<T>({ tier, system, input, schema, … })` returning Zod-validated objects (ARCHITECTURE §8.2). Adapters: Anthropic (`@anthropic-ai/sdk`) and Gemini (`@google/genai`). No multi-provider framework dependency.
- Two tiers: `fast` (per-PR summaries) and `smart` (narratives, cluster names). Env: `LLM_PROVIDER` (optional, auto-select by key presence; Anthropic preferred when both are present), `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `LLM_FAST_MODEL`, `LLM_SMART_MODEL`.
- Defaults: Anthropic `claude-haiku-5-5` / `claude-sonnet-5-5`; Gemini `gemini-4-hydrogen` / `gemini-4-neon` (see "Defaults note").
- No key → summarizing stage is skipped; the product is otherwise complete.
- Prompts are versioned files; outputs cached by `(subject, prompt_version, model, input_hash)`.
- PR text is untrusted: delimited input, schema-constrained output, no tools, escaped plain-text rendering, citation validator that drops claims citing PRs the person did not author/co-author.

## Consequences
- Switching provider is a config change; cached outputs from the other provider remain usable for display (readers accept any `ok` row for the current prompt version).
- Adapters must track SDK changes for structured output; both pass one shared contract test suite.
- Deterministic metrics never depend on LLM output (PR kind uses LLM only as a last-resort fallback, METRICS §4.2).

## Defaults note
Verified on 2026-11-19 against Google's published model list, changelog and pricing page (aistudio.google.com/docs, formerly ai.google.dev/gemini-api/docs). GA status is from the changelog; prices are standard paid tier, per 1M input / output tokens.

| Model | GA | Price | Google's positioning |
|---|---|---|---|
| `gemini-4-hydrogen` | 2026-11-12 | $1.50 / $7.50, free tier available | speed and efficiency for everyday work; the changelog's migration guidance from `gemini-3.8-flash` |
| `gemini-4-neon` | 2026-11-18 | $3 / $15, paid tier only | "frontier-level intelligence with fast end-to-end task completion" |
| `gemini-4-argon` | 2026-10-13 | $2 / $10 until 2026-11-30, then $4 / $20 | "efficient Gemini 4 frontier reasoning model" |
| `gemini-4-carbon` | 2026-11-10 | $2 / $10 until 2026-11-30, then $4 / $20 | "most capable reasoning model" |
| `gemini-3.8-flash` | 2026-09-02 | $0.75 / $3.75 until 2026-12-31, then $1.50 / $7.50 | previous Flash; `gemini-2.5-pro` is routed to it from 2026-12-01 |

- Fast tier: `gemini-4-hydrogen`, the current Flash-class model.
- Smart tier: `gemini-4-neon`. Google's list has no stable text model labelled Pro (`gemini-3.1-pro-preview` is a preview, `gemini-2.5-pro` is deprecated). Of the GA models positioned for reasoning and text generation, Neon has the lowest standing price; Argon and Carbon cost $4 / $20 from 2026-12-01. Hydrogen is cheaper still, but it is the fast tier's model and is aimed at speed, so keeping the tiers distinct costs little: the smart tier handles one call per cluster or person, not one per pull request.
- Cost tradeoff: Neon is paid-tier only. An operator on a free Gemini key gets one-line summaries (Hydrogen) but not cluster names or narratives; the stage reports `llm_model_unavailable` or an auth warning rather than failing. Set `LLM_SMART_MODEL=gemini-4-hydrogen` to run both tiers on the free-tier-capable model.
- Structured output uses `generateContent` with `responseMimeType: 'application/json'` and `responseJsonSchema`; thinking depth is set with `thinkingLevel` (`low` / `medium`, valid on Hydrogen and Neon).
- Anthropic ids carry no date suffix and are used as listed in the Claude API docs.
Google's lineup moves quickly: operators can pin other ids with `LLM_FAST_MODEL` / `LLM_SMART_MODEL`, and this note is updated whenever the defaults are.
