# Phase 4.1 發版驗收

**NO-GO。** 預設 Magpie 路由重測通過。嚴苛合成音檔仍重現 EKS 範圍誤讀，真人會議、回聽及實際 Notion 頁驗收維持 PENDING。正式轉錄使用 MAI 2.5，二次 ASR 使用 MAI 2，兩者均限定 Azure ZDR 並關閉 fallback。

## Actual API

| 狀態 | 執行證據 |
|---|---|
| PASS | 稍早以 `eval/e2e.py` 對隔離的原始碼服務跑兩檔合成語音，使用實際 OpenRouter 和 Magpie。乾淨術語 45/45，嚴苛 44/45，漏 `state lock`。兩檔均零簡體、分離 3/3、一致性 9/9。既有門檻為 44/45 與 40/45。 |
| PASS | 同一乾淨合成錄音初始無授權，二次 ASR 零次。用擁有者 API 批准該錄音 SHA-256 的 `secondary-asr` 用途，重新產生摘要後 OpenRouter Azure MAI 2 共 6 次 HTTP 200。撤銷該錄音授權，再產生摘要為 `pending`，新增二次外送 0 次。 |
| PASS | macOS arm64 執行檔成功建置，啟動後回報版本 `0.15.0`，內嵌 UI 與 Markdown runtime 通過比對。 |
| PASS | Magpie 恢復後，重建 macOS arm64 執行檔並用預設路由重跑。兩檔皆完成 Azure ZDR MAI 2.5 轉錄及 Magpie `claude-opus-5-5` 校對與摘要。乾淨 45/45，嚴苛 43/45，均達原門檻。嚴苛音檔漏 `refresh token`、`state lock`。兩檔均零簡體、分離 3/3、一致性 9/9。 |
| FAIL | 嚴苛合成音檔的原始 ASR 加入原音沒有的「都」，校對保留，摘要重點也寫成「都改用 Karpenter」。摘要對逐字稿的驗證為 `pass`。本次音訊複核為 `pending`，因此不能用摘要驗證判定音訊忠實度通過。 |
| PENDING | 30／60／120 分鐘具授權真人音訊、人工回聽與語意逐項核對。缺專用授權 Notion 頁，實際 Notion 讀寫與回復維持 PENDING。 |

前次執行檔測試中，Magpie 曾對 `claude-opus-5-5` 的 Devin 路由回 HTTP 403，兩場會議均進入 `recovery_required`。本次兩檔均完成，未重現 403。

本次各跑一檔。乾淨與嚴苛音檔端到端分別耗時 26 秒與 30 秒，OpenRouter ASR 共回報 US$0.00364。Magpie 用量紀錄沒有美元費用欄位，合計僅涵蓋 ASR。

## 自動化測試

`mise exec -- npm test` 通過 227／227。保留 186 項基線的情境與門檻，舊整頁替換情境改驗證專屬範圍更新。Notion 測試檔含 42 項。`git diff --check` 通過。

固定 capture-diff 保留兩筆 FAIL 樣本，分別為上游 ASR 加入「都」和校對遺失 `refresh token`。獨立 fixture 重播有四筆 SIMULATED，包含刻意不符合契約的案例。這些結果用來核對報表與回歸偵測。

## Mock API

- 應用端使用合成兩段錄音與 OpenRouter／LLM 替身。只有獲准那段發出二次請求。檢查唯讀權限、過期／撤銷授權、舊 run 拒絕、雙方 ASR 證據綁定及修訂後的歷史保存。
- 獨立 audio benchmark 授權測試使用替身。驗證沒有 manifest、內容雜湊或路徑不符、效期過期及非 Azure ZDR 路由時，前置檢查阻止外送。
- Notion API 替身涵蓋精確區塊替換、外部編輯、重跑、未知寫入、人工對帳及拒絕不安全寫入。實際 Notion markdown 序列化與併發行為以未來 sandbox 實測為準。
- 用替身執行 sandbox CLI，首次寫入、內容更新與回復共三次 PATCH，重跑相同內容零次 PATCH。第一版回復的範圍內容雜湊相符，範圍外文字及空白保留。並行外部編輯造成第二筆 PATCH 拒絕時，CLI 停止並保留備份。

## Simulated faults with actual local processes

`recovery.test.js` 使用隔離資料目錄及本機 Node 子程序，供應商為替身。SIGKILL 打在摘要回應已取得、run 目的檔尚未換名的窗口。重啟後原 key 回讀待確認，新 key 未確認回 409，並行確認只安排一份重跑。SIGTERM 打在完成 run 已儲存、會議 JSON 尚未更新的窗口。重啟使用已存結果，摘要請求次數維持 1。另測只存摘要而未完成講者提示的中斷與 timeout 狀態。

另注入已保存完成 run、但更新會議 JSON 失敗的故障。重啟後恢復已保存摘要，供應商替身收到的摘要請求維持 1 次。Markdown 標記併發變更、逾時後讀回舊內容，以及 rollback 會使在途 Notion 請求重新匹配，都有替身回歸。

這些結果區分遠端狀態不明與本機結果已落盤。`DATA_DIR` 由單一服務程序執行。逾時、失去回應與尚未持久化的工作仍可能曾由遠端處理。

[設計、狀態圖及獨立審查](../plans/2026-12-11-release-blocker-remediation.md) · [資料政策、交接及回復](../audio-grounded-meeting-intelligence.md) · [保留的 Phase 4 ASR 比較](2026-12-11-release-asr-comparison.md)

## Release DoD

- 保留原 186 項案例與原始門檻，完成三個 P0 的故障測試及隔離合成 E2E。
- 確認逐錄音授權的有效期、撤權及版本變動，並以有權限的擁有者完成真人複核閉環。
- 在授權 Notion 測試頁驗證精確更新、重跑零寫入、外部衝突、未知結果轉人工、範圍回復及頁面其他內容保留。
- 候選版本的預設 Magpie 執行檔 E2E 已通過。具授權的 30／60／120 分鐘真人會議仍待驗收。Phase 4 NVIDIA、Cohere 評測保留，本輪未重跑四模型比較。

