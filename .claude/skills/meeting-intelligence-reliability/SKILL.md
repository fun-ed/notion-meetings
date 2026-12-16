---
name: meeting-intelligence-reliability
description: Run notion-meetings validation when changing ASR routing, transcript normalization, TCP glossary alignment, high-risk audio review, meeting scope, note and image citations, summary evidence or Notion export.
---

# Meeting intelligence reliability

1. Read [the reliability runbook](../../../docs/meeting-intelligence-reliability.md) and [the audio review handover](../../../docs/audio-grounded-meeting-intelligence.md). Record each check as PASS, FAIL, PENDING or SIMULATED with its input, model and route.
2. Run raw ASR, audio review, transcript faithfulness and evidence-reference checks independently. Keep the full application E2E as a separate compatibility check. Replay the EKS audio regression and compare archived ASR and correction stages.
3. Run `mise exec -- npm test` and verify review state, timestamp evidence and publication gating. Use saved run history to resolve discrepancies between a current meeting and the transcript used for its summary.
4. Keep Azure-only ZDR for both OpenRouter requests. Obtain separate approval for the audio review path before sending meeting audio. Use the authorized corpus manifest and dedicated Notion sandbox described in the handover. Report missing prerequisites as PENDING.
5. Record measured sample count, cost and latency per stage, and save the rollback instructions and known limitations alongside the evidence.

## Check summary sources

- Compare the saved run's `transcript` with the selected speakers and intervals. Test turns that cross a boundary, multiple breaks, section order, and restoration of comment links. Use the full raw ASR output for model evaluation.
- Check `[n]` against the filtered transcript and `[筆記 n]` and `[圖片 n]` against `run.sources`. Note numbers count blank lines. Image numbers count all My Notes attachments, including unrecognized ones. Never send image bytes to the summary model.
- Verify that source edits invalidate stale links and block export. Check that missing or suspicious sources raise findings. Decisions, owners and deadlines require transcript evidence even when a note or image also supports the claim.
