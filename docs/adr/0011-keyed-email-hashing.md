# 0011 — Keyed (HMAC) email hashing

Status: Accepted (refines the initial design, which used plain sha256)

## Context
ShipLog must group commits by email without storing or displaying emails. Plain `sha256(email)` is reversible in practice: commit emails are public and guessable, so a dictionary of candidate emails maps hashes back to addresses.

## Decision
- Store `HMAC-SHA256(EMAIL_HMAC_KEY, lower(trim(email)))` as hex in every `*_email_hmac` column. `EMAIL_HMAC_KEY` (≥ 32 chars) is a required worker secret.
- Raw emails exist only in worker memory during scanning and identity resolution; GitHub lookups use sample commit SHAs, not emails.
- The UI shows GitHub login or display name only.

## Consequences
- A database leak does not reveal emails without the key.
- Rotating the key invalidates all hashes and requires a full re-ingest of every repository (documented in README operations).
- Cross-repo identity matching (global `email_resolutions`, unlinked people) works as long as all repos are ingested with the same key.
