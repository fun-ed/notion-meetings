# Audio-grounded Meeting Intelligence 交接

正式轉錄使用 OpenRouter `microsoft/mai-transcribe-2.5`。高風險音訊複核使用 `microsoft/mai-transcribe-2`，涵蓋範圍、否定、數字、HTTP 狀態碼、版本、日期、負責人、期限與破壞性操作。兩次請求皆限定 Azure、要求 ZDR 並關閉 fallback。每段以該錄音的時間軸裁切，預設前後各延伸一秒。複核保留兩份辨識結果與差異，不覆寫逐字稿。`agreement` 表示比較規則未發現差異，原音仍是人工複核依據。

![音訊與摘要驗證架構](images/meeting-intelligence-reliability.png)

[可編輯架構圖](images/meeting-intelligence-reliability.drawio) · [測試報告](research/2026-12-11-audio-grounded-verification.md) · [候選模型與端點](research/2026-12-11-openrouter-asr-candidates.md)

**Phase 4.1 判定 NO-GO。** 三個 P0 的本機及故障測試已通過，執行檔的預設 Magpie 合成 E2E 重測也已通過。嚴苛合成音檔仍重現 EKS 範圍誤讀，真人錄音、真人回聽及 Notion 實頁驗收維持 PENDING。 [Phase 4.1 發版驗收](research/2026-12-11-release-blocker-verification.md) · [Phase 4 ASR 歷史比較](research/2026-12-11-release-asr-comparison.md)

## 資料流與保留

`DATA_DIR/transmission-policy.json` 或 `MEETINGS_DATA_POLICY` 指定的 JSON 檔分別列出 `asr`、`audioVerification`、`llm`、`magpie`、`notion` 核准的 HTTP(S) origin。啟用檔案後，遺漏的欄位拒絕該用途。沒有檔案時，舊用途依原本設定運作，音訊複核仍必須明確允許 `audioVerification` 的 `https://openrouter.ai`。使用 Magpie 傳文字時需同時符合 `llm` 與 `magpie`。Notion 自己檢查 `https://api.notion.com`。來源資料的授權仍須分別涵蓋每個用途。

二次 ASR 另外檢查 `audioReview.consent`。擁有者必須逐一就錄音原檔 SHA-256、會議與段落 ID、`secondary-asr` 用途、授權依據及到期時間核准。屆期、撤銷或檔案更動後，阻止後續二次請求。已送出的請求可能已由供應商接收。獨立音訊 benchmark 使用同等條件的逐檔 manifest。人工回聽與本機修訂可在沒有外送授權時進行。

人工審核紀錄保存 run ID、逐字稿雜湊、錄音雜湊、片段與時間、primary／secondary 文字、審核者、決定與時間。錄音或逐字稿變動及新一輪處理需要重新審核。修訂保留原文與舊證據，並將摘要標為過期。未決事項在摘要標為「待人工確認」，Notion 匯出會再次讀本機檔案確認內容雜湊。

團隊知識以 `scope: "local-only"` 或 `scope: "external-provider-approved"` 管理。核准的條目填入 `destinations` 陣列。未分類的 `knowledge.json` 條目保留在本機。術語授權管的是額外帶入的提示詞與背景知識，會議音訊、逐字稿與筆記仍需各自的資料傳輸授權。

新原音、`meeting.json`、處理歷史與凍結參考檔以 `0600` 保存，新會議與 run 目錄以 `0700` 建立。裁切寫入本機暫存，正常結束或出錯後移除。清除會議資料會一併清除該目錄下的證據，垃圾桶保留 30 天。舊檔與外部備份沿用各自權限與保留政策。明示產出的 benchmark JSON 與 Notion sandbox 備份獨立於會議清除，依錄音授權期限人工清除。避免將真實資料放入版控。

Notion 寫前內容與工作日誌也含會議或頁面資料，應沿用備份權限與保留期限。它們獨立於個別會議目錄，不會隨會議垃圾桶清除。依資料授權清理已結案紀錄，未對帳的紀錄須先處理。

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
- **真人驗收** 只有授權內容才能建立 manifest。以 `--corpus-manifest` 與 `--secondary-approval` 執行實際音訊複核。manifest 需逐案填入原音 SHA-256、同意用途、到期日及 Azure-only ZDR 路由。
- **Notion 驗收** 在獲授權的專用測試頁，於 `sandbox-validation` 專屬範圍外加入獨立文字行 `授權：notion-meetings sandbox 驗證頁`，並在結束標記後保留一個區塊。設定 `NOTION_API_TOKEN`、`NOTION_SANDBOX_PAGE` 與 `NOTION_SANDBOX_AUTHORIZE=yes` 後，執行 `mise exec -- node scripts/verify-notion-sandbox.js`。非空白的範圍必須先以 `--adopt` 核對雜湊後認領。驗證相同內容零寫入、外部衝突、範圍回復及外部內容保留。發生錯誤時停止後續寫入並保留備份。 [匯出與對帳指令](meeting-intelligence-reliability.md)
- **中斷恢復** 只用一個服務程序開啟同一 `DATA_DIR`。啟動時套用已保存的完成 run，未完成則標為「待確認」。確認供應商可能已收到前一次請求，再以明示確認重試。可沿用保存的轉錄、校對及摘要檢查點。此流程沒有遠端 exactly-once 保證。 [狀態圖](plans/2026-12-11-release-blocker-remediation.md)

## Rollback 與限制

1. 暫停受影響會議的匯出。要停用新音訊複核外送，移除政策中 `audioVerification` 的 OpenRouter origin。保留原音、`meeting.json`、處理 run 與 Notion 寫入紀錄。
2. 備份 `DATA_DIR` 後停止對應服務。在獨立資料副本啟動曾驗證版本。回退至舊版期間停用 Notion CLI，避免退回整頁替換行為。核對 Azure ZDR pinning、原音、逐字稿與 run 讀取。
3. Notion 寫入結果不明時，保留日誌，先讀回專屬範圍。若讀到預期版本，可確認已套用。若仍是寫前內容，維持待對帳。由頁面擁有者確認當前內容，必要時修改範圍使舊寫入失效，再核對日誌並依維運手冊結案。只有確認範圍、授權與安全前置條件後才回復。回復後比對範圍雜湊。若程序中斷留下 `.lock`，先確認持有者已退出並保存日誌，再人工移除該鎖。Notion 未提供頁級原子 CAS，讀寫間仍可能發生競爭。

目前複核依逐字稿觸發，被兩次 ASR 都漏掉的詞、沒有觸發訊號的段落與裁切邊界誤差仍可能漏檢。每次最多嘗試 20 段，超額片段標記未複核。真人資料與實際 Notion 頁的驗收狀態見測試報告。
