// Prompt versions are `<id>@<N>` (ARCHITECTURE §8.3). They live here, not in `@shiplog/llm`, so
// that the web app (which must not import the llm package) can read only the summaries written by
// the current prompt. A test in `@shiplog/llm` checks each prompt file against these constants.

/** Per-PR one-line summaries (`pr_summaries.prompt_version`). */
export const PR_SUMMARY_PROMPT_VERSION = 'pr-summary@1';
/** Feature cluster names (`llm_cache.prompt_version`). */
export const CLUSTER_NAME_PROMPT_VERSION = 'cluster-name@1';
/** Person narratives (`run_person_narratives.prompt_version`). */
export const PERSON_NARRATIVE_PROMPT_VERSION = 'person-narrative@1';
