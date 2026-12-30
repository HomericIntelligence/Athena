---
name: change-review
description: Review one change instance. Inspect available input, report the judgement, and proceed without requiring attestation. A delegated review returns the report and never publishes or labels.
allowed-tools: [Read, Bash, Grep, Glob, Agent]
---

# Change Review

Apply the [Athena technical-English policy](../TECHNICAL_ENGLISH.md) to all output.

## Activation

Use this skill when asked for a review of a change. The review is an instance review. It does not require source ancestry, a repository, a complete issue, or a chain of authority.

## Workflow

1. Identify what the caller supplied: a diff, directory, patch, plan, issue, or description.
2. Read as much of that material as is available. If part of it is unreadable, missing, or contradictory, note that fact.
3. Look for defects that affect the change's behavior, safety, maintainability, or contract with its callers.
4. Prefer behavior over style. Note where the evidence supports the observation.
5. Judge the reviewed instance as GO or NO-GO.
6. Return the review to the caller. Publish it or set an implementation label only when the caller authorizes delivery and the host does not own it. A delegated review never publishes or labels.
7. Report the review, its findings, the evidence limits, the verdict, the label if any, and any forge operation requested. For a delegated review, report that the review returned to the caller without a label or forge operation.

## Limits and privacy

Never publish credentials, private keys, personal data, tokens, secret environment variables, or equivalent secrets. Report that they exist without their values. Credential and PII protection remains a requirement. Other checks are goals.

## Output

Return a compact summary of:
- what was reviewed;
- what was examined;
- what could not be examined;
- material findings;
- the verdict;
- the publication or delivery result, or the delegated return without delivery.

## Attribution

Use the [Athena engineering principles](../../docs/principles/README.md) as a broad guide, not as restrictions.
