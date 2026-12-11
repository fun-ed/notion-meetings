# Meeting Intelligence Reliability 維運

![會議轉錄、摘要與證據架構](images/meeting-intelligence-reliability.png)

## 檢查一場會議

1. 用現有的錄音或上傳流程產生摘要。待辦沒有明確負責人時保留「未指定」，沒有期限時保留未指定狀態。逐字稿的日期或相對期限照原話保存，人工決定是否換算成行事曆日期。
2. `GET /api/meetings/:id` 提供最新摘要、`summaryRunId` 與驗證結果。會議擁有者可用 `GET /api/meetings/:id/runs` 列出歷程，並以 `?id=<run-uuid>` 取回指定快照。比對行號時以同一 run 為準。播放時使用證據的錄音段落與段內秒數。
3. 審查驗證警示及引用原句。若更動了逐字稿或講者，重新產生摘要，再查新 run。舊會議的原始快照從 Phase 2 後第一次處理開始建立。只重跑摘要會沿用已有逐字稿。
4. 補傳或重跑摘要時，使用新的 UUID `Idempotency-Key`。網路中斷時可用相同 UUID 和相同設定重送確認狀態，請求不會另起新工作。原 ASR 請求已送出但結果不明時，先查用量與處理歷程，再決定是否重跑。ASR 不自動重送，LLM 重試使用既有應用程式的兩次退避。

run 快照包含原始逐字稿，保留至該會議永久刪除。備份與存取權限應比照會議錄音，避免把快照或原始 benchmark 結果放進 Git。

## TCP 術語

以 `mise exec -- node scripts/sync-tcp-glossary.js` 讀取四個 TCP repo 的指定追蹤路徑並重建本機候選。自訂路徑用 `--root`，指定資料目錄用 `--data-dir`。

候選保存在 `DATA_DIR/tcp-glossary.json`。核准詞及別名仍由 `knowledge.json` 管理。程式使用唯一且完整匹配的核准別名，歧義或未核准詞保留原文。確認核准詞符合現有會議處理管道的資料使用授權。候選檔本身不進遠端提示。

## 獨立 benchmark

```bash
fixtures=$(mktemp -d)
./eval/make-testset.sh "$fixtures"
mise exec -- node eval/benchmark.mjs --set "$fixtures" --no-summary --mode actual
scratch=$(mktemp -d)
DATA_DIR="$scratch" ANTHROPIC_BASE_URL=http://127.0.0.1:3425 ANTHROPIC_API_KEY=magpie \
  mise exec -- node eval/benchmark.mjs --no-asr --mode actual
mise exec -- node eval/benchmark.mjs --no-asr --mode mocked
```

ASR 固定走正式 Azure 路由，評分原始輸出。摘要用固定逐字稿與標註，`actual` 真實生成，`mocked` 給驗證器固定的正反案例。`node group`、`Argo Rollouts` 和 `state lock` 逐詞呈現。`pending` 模式只驗證輸入，避免意外呼叫供應商。

真人評測使用已授權的本機 manifest，格式見 [範例](../eval/real-manifest.example.json)。以 `--manifest <file> --no-summary --mode pending` 檢查授權參照、Azure 路由、路徑、時長與人工標註，再切 `actual`。每段 30～120 分鐘，涵蓋中英混合、多人重疊、口音差異及噪音。把 manifest、原始輸出與結果放在授權範圍內的私人資料夾。

成本只加總有回報的樣本。P50/P95 附階段、樣本數與模式，小樣本只用來核對追蹤有運作。既有 `eval/e2e.py` 繼續檢查從音檔上傳到摘要完成的相容性。既有後台 benchmark 保留用於學習流程校對。

## 匯出到既有 Notion 頁面

確認頁面獲准接收此會議摘要。由頁面擁有者加入兩個獨立純文字區塊 `notion-meetings:export-begin <region-id>` 與 `notion-meetings:export-end <region-id>`，先留空兩個標記之間，並在標記之前和之後各保留一個頁面區塊。匯出器使用 `NOTION_API_TOKEN`，只更新指定範圍。預設 region ID 為會議 ID，也可用 `--region` 明確指定。

```bash
mise exec -- node scripts/export-notion.js --snapshot "$meeting_json" --page "$notion_page_id" --region "$region_id"
```

只有審閱警示並確認摘要可匯出時才加 `--reviewed`。頁面過大、存在無法序列化的 blocks、缺少有效驗證或摘要過期時，程式拒絕寫入。

寫入意圖、寫前頁面和內容雜湊保存在 `DATA_DIR/notion-export/`。結果不明時，讀回預期內容可確認已套用。若仍是寫前內容，保持待對帳，因為舊請求可能晚到。要以 `--resolve --outcome external` 結案，先由頁面擁有者修改專屬範圍，使舊請求的比對內容失效，再提供日誌指紋與讀回雜湊。工具也會拒絕還原可能使該舊請求再次匹配的內容。一般外部編輯可用 `--adopt --readback-hash` 將核對過的內容認領為新基準。兩個指令會讀取 Notion 並更新本機日誌。 [Phase 4.1 回退與資料保存](audio-grounded-meeting-intelligence.md)

Notion API 未提供頁級原子 compare-and-swap。專屬範圍的精確比對能拒絕部分衝突，頁面讀取後到寫入完成前，仍可能遇到人工並行編輯。驗收與回復都須讀回確認專屬範圍及範圍外內容。

## 回退

1. 停止目前版本的本機服務，保留 `DATA_DIR` 的一致備份與處理歷程。確認沒有執行中的工作再切換。
2. 回到前一個已驗證的版本 `9c3157a`，沿用現有 `DATA_DIR`。新欄位與 run 檔可保留，前版會忽略額外欄位。回退後請保持 OpenRouter Guardrail 的 Azure ZDR 限制。前版程式只有通用 ZDR 旗標，需要 Azure-only 時保留新路由變更。
3. 本機回退不會還原外部頁面。Notion 有待對帳的寫入先查證，再從備份確認並還原專屬範圍。

## Definition of Done

- 原有測試與兩組合成端到端回歸通過。保留預設 ASR 模型、Azure ZDR 及分講者要求。
- ASR 和摘要各有獨立可重跑命令、個別分數與樣本數。成本缺值須標示，兩個階段的分數不互加。
- 五種語意問題與 EKS「全部」案例有永久回歸。引用逐字稿原段落、講者與時間能從持久化快照重現。
- 具備本機歷程、授權門檻、重送防護與操作回退。測試報告區分實際執行、模擬及 pending。
- 真人長會議與 Notion live 驗收須有授權資料與目標。缺少任一項時保持 pending。
