---
name: meeting-intelligence-reliability
description: Run notion-meetings Phase 2 validation when changing ASR routing, transcript normalization, TCP glossary alignment, summary evidence, semantic validation or Notion export.
---

# Meeting intelligence reliability

1. Read [the runbook](../../../docs/meeting-intelligence-reliability.md). Record the model and route, input type, run count, and whether execution used a live service, a test double, or remains pending.
2. Run the ASR and summary benchmark separately. Score raw ASR before correction and generate summaries from the fixed transcript fixture. Keep the full application E2E as a separate compatibility check. Completion requires a separate result for each stage.
3. For evidence changes, run `mise exec -- npm test` and confirm the EKS scope regression and all cited speaker/time/segment assertions. Open the stored run if the summary or evidence differs from the transcript used at generation time.
4. For real audio, use only an authorized local manifest and preserve Azure-only ZDR. For Notion, verify with the test double unless an authorized destination exists. For TCP vocabulary, report aggregate counts and keep candidates on this machine.
5. Update the report with observed outcomes and keep pending checks visible. Use the runbook’s rollback section before modifying an existing dataset or external page.
