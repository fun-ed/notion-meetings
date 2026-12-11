# Phase 4.1 發版阻擋修復設計

這是 Core 變更，範圍限會議工作恢復、人工複核及 Notion 寫入。基線為 Phase 4 NO-GO 報告與 186 項測試。現有 JSON、原子檔案更名與會議寫入佇列仍是持久化邊界。一次只以一個服務程序開啟同一個 `DATA_DIR`。

| P0 | 根因 | 責任邊界與最小修法 | 驗收 |
|---|---|---|---|
| 工作恢復 | 會議先存 busy 與 idempotency key，worker 只在記憶體。啟動時不處理忙碌紀錄。 | `server.js` 給排程一個持久 run ID。啟動只核對本機 run，能讀回完成結果便提交，結果不明就進待確認而且禁止自動外送。使用者明示重試後，沿用已持久的 section／摘要檢查點。相同 key 重放查同一工作。 | SIGTERM、SIGKILL、timeout、供應商回完但本機未保存、已保存未發布、兩種 key、並行請求。區分已保存與結果不明。 |
| 人工複核 | UI 只能回聽。匯出信任無版本綁定的文字證據。二次 ASR 只查 origin。 | 每個錄音以 SHA-256 保存授權範圍及核准者。前端提供擁有者逐段回聽、確認與修訂。伺服器以 run、逐字稿雜湊、原音雜湊及片段時間核對，保留雙方文字與審核紀錄。修訂使摘要過期，可重新產生摘要，舊證據只留歷史。未決意見禁止確認決策及安全匯出。 | 權限、未授權零外送、過期／撤權或檔案內容變更、複核中修訂、重新產生與歷史讀回。 |
| Notion 寫入 | 目前用整頁 `replace_content`，現有內容與遠端未知結果均無持久核對。 | 擁有者在目標頁預留專屬範圍。匯出使用 Notion `update_content` 做單一範圍精確替換。寫前保存 preimage、預期雜湊與 intent。未知結果先 GET 對帳，無法確認時零 PATCH，人工依讀回雜湊解鎖。Sandbox 使用同一安全路徑。官方 API 未記載頁級原子 compare-and-swap，讀寫之間仍有競爭窗口。 | 外部編輯、缺失或重複 marker、相同輸出零 PATCH、請求逾時後晚到、穩定的人工處理、確定拒絕後可重試。 |

```mermaid
stateDiagram-v2
    [*] --> transcribing: 有待轉錄段落
    [*] --> summarizing: 已有逐字稿
    transcribing --> correcting: 原始轉錄已保存
    transcribing --> summarizing: 無需術語校對
    correcting --> summarizing: 校對結果已保存
    summarizing --> done: 完成 run 已保存並套用
    transcribing --> recovery_required: 中斷或請求結果不明
    correcting --> recovery_required: 中斷或請求結果不明
    summarizing --> recovery_required: 中斷且無完整 run
    recovery_required --> transcribing: 明示重試且有待轉錄
    recovery_required --> summarizing: 明示重試且逐字稿已保存
    summarizing --> error: 確定失敗且無檢查點
    done --> [*]
```

```mermaid
stateDiagram-v2
    [*] --> preflight
    preflight --> unchanged: 內容相同
    preflight --> blocked: 標記無效或內容發生衝突
    preflight --> pending: 先保存寫前內容與寫入意圖
    pending --> applied: PATCH 或讀回確認預期內容
    pending --> rejected: API 明確拒絕
    pending --> pending: 結果不明或只讀到寫前內容
    pending --> resolved: 人工核對日誌指紋與讀回雜湊
    rejected --> preflight: 操作者重試
```

用現有測試入口 `mise exec -- npm test`，保留原有案例。新故障測試使用隔離資料目錄、合成輸入及供應商替身，實際程序信號與模擬服務各自標記。30／60／120 分鐘真人、真人回聽與 Notion 實頁缺授權時維持 PENDING。不重跑四模型比較。例行復原不得保證遠端 exactly-once。

Notion 依據 [Update page markdown](https://developers.notion.com/reference/update-page-markdown)。發版前要由獨立 reviewer 核對三個邊界、狀態重入、資料損失與不必要的抽象。

## 獨立設計審查

Claude Sonnet 5.5 透過唯讀 review profile 檢查三個 P0。採納啟動時核對落盤 run、明確列出逐錄音授權欄位、匯出時獨立重算雜湊、改用 Notion 專屬範圍及保留既有測試情境。`activeRunId` 識別當前工作。run 檔的完成結果可在重啟時直接套用。Notion 讀到原內容只能證明當下尚未觀察到變更，逾時仍須維持待對帳，避免晚到請求與重試相撞。

獨立實作審查指出 sandbox 繞過日誌、回復前沒有核對上一版、人工可解鎖可能仍在途的寫入、標記行缺少比對邊界，以及匯出入口可以跳過審核。整合後，應用與 sandbox 共用寫入日誌，sandbox 每一筆寫入都檢查前一版雜湊，發生錯誤即停止。匯出一律驗證會議快照。未確認的前次請求須先讀回對帳，改判為外部版本前必須讓舊比對內容失效。原內容若可能讓該請求再次匹配，工具拒絕回復。Notion 仍需實頁確認 `update_content` 對標記及空白的實際序列化。
