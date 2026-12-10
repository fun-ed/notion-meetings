# Meeting Intelligence Reliability Hardening

This is a core change. It touches meeting processing, persisted evidence and external routing. The benchmark and glossary commands are leaf changes. Review the core diff line by line before rollout.

```mermaid
flowchart TD
    A[Audio section] --> B[OpenRouter Azure ZDR ASR]
    B --> C[Raw and normalized transcripts]
    C --> D[Glossary correction]
    D --> E[Markdown summary]
    E --> F[Semantic validation and evidence]
    F --> G[Meeting run history]
    B --> H[ASR benchmark]
    E --> I[Summary benchmark on fixed transcripts]
```

## Scope and acceptance

- Keep MAI-Transcribe 2.5 and the existing E2E thresholds. Score raw ASR separately from a summary generated against frozen text. Keep the three named regression terms and assert their presence in the fixture.
- Keep versioned, meeting-local processing evidence. Resolve citations against the transcript snapshot, including section, speaker and time. Surface unsupported or uncertain claims separately from the existing Markdown format. Cover scope expansion, flipped negation, quantities, owner and unsupported conclusions with permanent fixtures.
- Keep OpenRouter pinned to Azure ZDR and fail closed on routing restrictions. Check request/response schema, timeouts, bounded retry policy, usage and failure cases. Measure P50/P95 and cost by stage, with sample counts and test type.
- Generate TCP glossary candidates from allowlisted, tracked identifiers in the four local repository layouts. Keep candidates local and separate from the manually curated knowledge file. Match explicit aliases locally. Only approved terms can enter the existing remote prompt workflow.
- Test real long recordings only from an approved private manifest and report unverified cases as pending. Require 30–120 minutes, mixed language, overlap, accent variation and noise across the authorized corpus.
- The current app runs locally and has no Notion API writer. A live Notion write requires a target and authorization. Quarantine ambiguous create results if a writer is added so a retry cannot silently make a second page.

## Verification and rollback

- Run `mise exec -- npm test` and the existing isolated `eval/e2e.py` with the clean and harsh fixtures. Classify test doubles and live provider runs separately. Run stage benchmarks independently and report actual costs and timings only where observed.
- Acceptance includes a valid cited summary, an EKS scope expansion flagged against its source, and Azure failing closed when it cannot serve a request. Real recordings and Notion writes require separate evidence.
- Back up the meeting data directory before deployment. To roll back, return to the preceding release while retaining the backup and any additive evidence files. Review any in-flight provider or writer receipt before resuming runs.
