# Phase 3 — Audio-grounded Meeting Intelligence

Core change. Attach immutable, timestamped audio review to the existing processing history and gate outward publication on unresolved review. No replacement of MAI 2.5 or rewrite of the stable meeting flow. Retain all Phase 2 fixtures and thresholds.

```mermaid
flowchart TD
    A[Original audio] --> B[MAI 2.5 / Azure-only ZDR]
    B --> C[Raw and corrected transcript]
    A --> D[Timestamped private clip]
    C --> E[Risk detection]
    E --> D
    D --> F[OpenRouter MAI 2 / approved Azure-only ZDR]
    F --> G[Audio review evidence]
    C --> H[Summary and transcript validation]
    G --> I[Run history and manual review]
    H --> I
    I --> J[Explicit export to authorized Notion test page]
```

- Deterministic regression uses synthetic waveforms and pinned primary and secondary responses. Live OpenRouter calls receive their own evidence labels. Local Whisper remains a research comparator. Unavailable, ambiguous and disputed results enter review. Both transcripts are preserved, and model agreement cannot establish ground truth.
- Compare Phase 1 and Phase 2 archived synthetic runs at raw, normalized and corrected stages. Keep raw terminology gates and compare independently of post-processing.
- Validate summary negation, numeric meaning and citations with frozen claim/segment pairs. Measure ASR, audio, transcript and evidence accuracy separately.
- Classify outbound ASR, model-provider text, Magpie and Notion traffic separately. Keep private terms local unless explicitly approved for the external destination. Audit file modes, deletion and benchmark retention. Preserve Azure-only ZDR routing.
- Real benchmarks require separately authorized 30-, 60- and 120-minute cases and a dedicated authorized Notion test page. Keep missing cases pending. Exercise old and new paths with targeted tests, the full suite, synthetic E2E, and direct live stage checks. Rollback preserves run history and Azure routing restrictions.
