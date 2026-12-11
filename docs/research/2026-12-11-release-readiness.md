# Phase 4 發版就緒審查

**NO-GO。** Phase 3 基準 `d2d71c1` 重跑 186/186 項全過，四款 ASR 的 40 次合成測試也完成。重啟後無法重試、人工複核沒有可信的完成路徑、語料授權沒有綁到實際外送。真人會議與 Notion 實頁缺驗收證據。保留 MAI 2.5 與 Azure-only ZDR，暫緩發版。

## Architecture Review

審查 `643a42e..d2d71c1` 的三個提交與 45 檔差異。Phase 1 更換正式 ASR 並維持 Azure pinning。Phase 2 保存各階段輸出、分開測原始 ASR 與摘要。Phase 3 由 `server.js` 管理工作與供應商，`audio-verification.js` 本機裁切、標記風險、保留比較證據，`faithfulness.js` 對摘要語意與引用檢查。`notion-export.js` 管理匯出與讀回，獨立 CLI 管理實頁驗收。

| 優先 | 發現 | 證據與發版條件 |
|---|---|---|
| P1 | 重啟後工作停在忙碌狀態 | 用隔離合成會議模擬已持久化的 `summarizing`，重啟後仍維持該狀態，新 key 重試回 HTTP 409。讀同一 key 只回 replay，沒有 worker。啟動時辨識中斷工作，保全 run 與原音，確認使用者明示重試才再外送。 [server.js](../../server.js#L1971) |
| P1 | 人工複核可回聽，缺少可信完成路徑 | UI 有 `seek()` 連結，只有匯出器讀 `manualReview`。需要由有權限的使用者完成逐段確認，綁定當次 run、音檔與待複核片段。 [摘要介面](../../public/index.html#L1828) · [匯出](../../notion-export.js#L95) |
| P1 | 引用範圍展開缺完整的安全整數檢查 | 目前以區間差限制展開，超出安全整數的端點仍可能使迴圈無法前進。要先拒絕非法端點並依來源長度限制展開。 [引用解析](../../faithfulness.js#L35) |
| P2 | 摘要完成時漏比對參與者修改 | 參與者會限制 owner。完成時只比對筆記、講者及逐字稿，可能清掉編輯已寫入的 stale 標記。 [server.js](../../server.js#L981) |
| P2 | 術語資料流與 benchmark 指紋漂移 | 正式用途分支略過 `learned.json`，校對固定要求同時核准 LLM 與 Magpie。指紋仍使用不同的術語與別名。保留私有詞保護，依實際校對目的地解析核准集合與指紋。 [詞彙](../../server.js#L723) · [指紋](../../server.js#L917) |
| P2 | 驗收入口有重複資料模型與缺少可用證據 | Capture reader 沒有沿用 run 的 stage schema，舊檔把 raw 當 normalized。音訊 runner 可能 probe legacy `file` 卻裁切 `sections`。另有 simulated 期望失敗與 actual import failure 仍能 exit 0 的路徑。優先共用現有 run/section 定義並修正驗收失敗狀態。 [音訊 benchmark](../../eval/audio-benchmark.mjs#L117) · [摘要/ASR benchmark](../../eval/benchmark.mjs#L288) |

重複的路由及 schema 判斷已在上表指出。`manualReview` 目前只有讀取端，是未接通的資料流。保留現有責任邊界，針對阻擋項做局部修正。

## Security Review

| 優先 | 發現 | 發版條件 |
|---|---|---|
| P1 | 正式二次 ASR 依部署 origin 放行。實際批次驗證使用整批同一字串，獨立於逐案 manifest。 | 外送前核對錄音、目的地、核准用途與效期。正式路由維持 Azure ZDR 和禁止 fallback。 [正式入口](../../server.js#L974) · [批次入口](../../eval/audio-benchmark.mjs#L507) |
| P1 | 音訊複核的結構問題可能沒反映到狀態。Raw 簡體或後處理新增的風險也可能漏偵測。 | 取兩份文字的風險訊號，在比較副本做簡繁正規化。截斷、無效或漏驗範圍一律保持未決。 [音訊引擎](../../audio-verification.js#L278) |
| P1 | Notion 匯出可以包含 validator 未涵蓋的附加段落或格式外待辦。舊 validation 相容路徑也過於寬鬆。 | 將實質內容、待辦與引文納入同一驗證契約，缺少必要欄位或未驗區段時停止匯出。 [validator](../../faithfulness.js#L142) · [匯出](../../notion-export.js#L161) |
| P1 | Notion sandbox 標記判斷太寬。回復可能覆蓋其他編輯，或遭晚到的 PATCH 覆寫。 | 授權標記須有完整獨立行。已知當次內容才進行還原。遇到不明寫入狀態停止後續 PATCH，保留備份。用正式匯出入口證明 replay 零 PATCH。 [sandbox](../../scripts/verify-notion-sandbox.js#L74) |
| P1 | 摘要請求排入佇列後未重新確認最新分享權限。 | 啟動工作前重新核對操作人及會議授權。加入撤權期間請求的回歸測試。 [server.js](../../server.js#L1971) |
| P2 | Magpie 通道辨識使用 raw URL，政策用 canonical origin。 | 兩處共用同一 origin 規則，確認大小寫等價 URL 仍須 Magpie 專屬核准。 [server.js](../../server.js#L538) · [政策](../../data-policy.js#L7) |

## Real-world Acceptance Report

| 狀態 | 項目與證據 |
|---|---|
| PASS | 發版候選原有 186/186 測試。本次獨立 ASR 請求 40/40 成功，合成音檔限制的錯誤雜湊被拒絕，未建立輸出目錄。前次真實 API 合成 E2E 45/45、43/45，兩場講者一致性 9/9。 |
| FAIL | 模擬持久化中斷後，實際啟動本機服務並呼叫 API，驗出工作仍卡住且重試 409。人工回聽的完成未接入。獨立嚴苛 ASR 必測術語門檻仍未通過。 |
| SIMULATED | 現有 suite 驗證摘要 idempotency key、Notion 同內容零重寫、HTTP 錯誤及還原、音訊差異與裁切、30 天垃圾桶清除。讀回連結的位置與 `seek()` 路徑已檢查，真人聆聽仍待驗收。 |
| PENDING | 30、60、120 分鐘獲授權真人錄音和人工標註，實際 Notion 測試頁和其回復驗收。完整的真實工作中斷、重新啟動與供應商重試、benchmark 獨立匯出資料的保留期限、舊音檔 mode 盤點仍待驗證。 |

新合成音檔、會議 JSON 和 run JSON 先前已實際核對為 `0600`，會議目錄 `0700`。原音保存在會議目錄，保留中的會議目前無固定音檔 TTL。移入垃圾桶後以 30 天計算清除。需要可留存的授權期限與本機保留策略才能完成真人驗收。

## Known Limitations

模型一致只表示兩份辨識未觸發既有差異規則。誤聽可能共通，超出風險偵測的範圍仍得人工確認。四模型比較只包含兩個合成音檔，時間戳已查結構與範圍，真實對齊誤差待測。詳見 [ASR Comparison Leaderboard](2026-12-11-release-asr-comparison.md)。

## Release DoD

- [x] 用固定提交審查架構、原始需求與安全邊界。保留原 186 項測試。
- [x] 用限定雜湊的獨立 runner 比較四模型。正式 Azure-only ZDR 維持。
- [ ] 關閉 P1 問題。覆蓋授權、人工複核、資料完整性、Notion 寫入不確定狀態及中斷重啟。
- [ ] 用發版提交重跑原始三詞與合成 E2E。保留原門檻與所有失敗記錄。
- [ ] 驗收有授權的 30、60、120 分鐘真人會議及專用 Notion 頁。確認回聽連結、審核、零重複 PATCH、備份與回讀。
- [ ] 對實際發版候選執行目標平台建置、執行檔 smoke test、確認 GitHub 遠端提交。

## Rollback Runbook

1. 遇到錯送或錯誤寫入，先暫停受影響會議的外送與 Notion 匯出。可在政策移除 `audioVerification` origin 阻止新的複核請求，保留現有 run。
2. 以限制權限的副本備份 `DATA_DIR`，記錄執行版本、尚在處理的會議及各 run，再停止對應服務。在獨立資料副本以已驗證的上一個執行版本啟動，核對音檔可讀、歷程可讀及主要路由仍限定 Azure ZDR。Phase 2 缺 Phase 3 音訊匯出 gate，回退期間暫停相關匯出。
3. Notion 有不明 PATCH 結果時，先讀回核對當前雜湊。遇未知版本或尚可能晚到的請求，停止覆寫，保留原始備份並確認頁面狀態。獲專用頁授權且目前版本可辨識後才回復。重讀並比對備份雜湊，保留回復證據。
4. 回復後重跑合成 smoke、權限與讀回檢查。確認未決工作由操作者明示重試，避免重複向供應商送音訊。
