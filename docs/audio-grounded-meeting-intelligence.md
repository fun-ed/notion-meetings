# Audio-grounded Meeting Intelligence 交接

正式轉錄使用 OpenRouter `microsoft/mai-transcribe-2.5`。高風險音訊複核使用 `microsoft/mai-transcribe-2`，涵蓋範圍、否定、數字、HTTP 狀態碼、版本、日期、負責人、期限與破壞性操作。兩次請求皆限定 Azure、要求 ZDR 並關閉 fallback。每段以該錄音的時間軸裁切，預設前後各延伸一秒。複核保留兩份辨識結果與差異，不覆寫逐字稿。`agreement` 表示比較規則未發現差異，原音仍是人工複核依據。

![音訊與摘要驗證架構](images/meeting-intelligence-reliability.png)

[可編輯架構圖](images/meeting-intelligence-reliability.drawio) · [測試報告](research/2026-12-11-audio-grounded-verification.md) · [候選模型與端點](research/2026-12-11-openrouter-asr-candidates.md)

## 資料流與保留

`DATA_DIR/transmission-policy.json` 或 `MEETINGS_DATA_POLICY` 指定的 JSON 檔分別列出 `asr`、`audioVerification`、`llm`、`magpie`、`notion` 核准的 HTTP(S) origin。啟用檔案後，遺漏的欄位拒絕該用途。沒有檔案時，舊用途依原本設定運作，音訊複核仍必須明確允許 `audioVerification` 的 `https://openrouter.ai`。使用 Magpie 傳文字時需同時符合 `llm` 與 `magpie`。Notion 自己檢查 `https://api.notion.com`。來源資料的授權仍須分別涵蓋每個用途。

團隊知識以 `scope: "local-only"` 或 `scope: "external-provider-approved"` 管理。核准的條目填入 `destinations` 陣列。未分類的 `knowledge.json` 條目保留在本機。術語授權管的是額外帶入的提示詞與背景知識，會議音訊、逐字稿與筆記仍需各自的資料傳輸授權。

新原音、`meeting.json`、處理歷史與凍結參考檔以 `0600` 保存，新會議與 run 目錄以 `0700` 建立。裁切寫入本機暫存，正常結束或出錯後移除。清除會議資料會一併清除該目錄下的證據，垃圾桶保留 30 天。舊檔與外部備份沿用各自權限與保留政策。明示產出的 benchmark JSON 與 Notion sandbox 備份獨立於會議清除，依錄音授權期限人工清除。避免將真實資料放入版控。

## 操作與 DoD

```bash
mise exec -- npm test
mise exec -- node eval/audio-benchmark.mjs --capture-diff eval/fixtures/capture-diff-cases.json
mise exec -- node eval/audio-benchmark.mjs --verify-fixtures eval/fixtures/verify-cases.json --simulated
mise exec -- node eval/audio-benchmark.mjs --preflight eval/real-corpus-manifest.example.json
```

- **ASR Accuracy** 使用 `eval/benchmark.mjs` 評估原始辨識及術語。應用 E2E 用 `eval/e2e.py` 檢查完整流程，保留既有術語及講者門檻。
- **Audio Faithfulness** 以 `eval/audio-benchmark.mjs` 重播 EKS 範圍案例。用原音與人工標註判斷範圍、否定及其他高風險資訊。模型輸出一致仍可能同時誤聽。API 失敗、資料不完整、差異及未覆蓋片段須進入複核狀態。
- **Transcript Faithfulness** 對固定逐字稿跑摘要 benchmark。檢查否定、數字、範圍、owner、deadline 與原文支持。
- **Evidence Reference Accuracy** 檢查引用的行、內容、講者和時間指向實際支撐主張的片段。摘要頁的待回聽清單可跳到原音，過期摘要由該次 run 的快照查核。
- **真人驗收** 用 `eval/real-corpus-manifest.example.json` 建立專用 manifest。30、60、120 分鐘各自核對中英夾雜、多人、語音重疊、口音、噪音、專業詞彙與授權。實際跑音訊複核時提供 `DATA_DIR` 的政策與 `--secondary-approval`，保存各次樣本數、成本、P50/P95 與人工標註結果。缺少錄音或授權時標記 PENDING。
- **Notion 驗收** 專用授權頁及 token 就緒後，使用 `scripts/verify-notion-sandbox.js` 檢查寫入、確認、重跑、更新及回復。測試會暫時取代頁面，執行前先核對 scope。模擬結果獨立標示 SIMULATED。未完成的音訊複核會阻擋匯出。摘要的 `--reviewed` 只適用於摘要警示。

## Rollback 與限制

要停用複核送出，移除 policy 中 `audioVerification` 的 OpenRouter origin，保留原音、逐字稿與 run 證據。高風險結果仍需人工處理。應用版本 rollback 可從確認的 Phase 2 Git 版本另開 checkout 啟動，先備份資料目錄並保留目前的 Azure ZDR 設定。Phase 2 不執行 Phase 3 的音訊匯出檢查，回退期間暫停匯出受影響的會議。Notion sandbox 的回復以原始 Markdown 備份和讀回雜湊為準。

目前複核依逐字稿觸發，被兩次 ASR 都漏掉的詞、沒有觸發訊號的段落與裁切邊界誤差仍可能漏檢。每次最多嘗試 20 段，超額片段標記未複核。真人資料與實際 Notion 頁的驗收狀態見測試報告。
