# Phase 3 驗收報告

Phase 3 的自動測試、合成音檔應用 E2E、固定逐字稿摘要通過。嚴苛音檔的獨立原始 ASR 回歸仍有漏詞。真人長會議、實際 Notion 頁及兩個候選模型的直接比較待驗證。

| 狀態 | 驗收 | 結果 |
|---|---|---|
| PASS | 自動測試 | `mise exec -- npm test` 186/186，含既有 117 項。新增 EKS 合成語音裁切、範圍正反向、授權、超額、逾時、差異、清除及 Notion 匯出檢查。 |
| PASS | 應用 E2E，合成語音，實際 API | 乾淨 45/45、嚴苛 43/45。兩組均 0 簡體、講者分離 3/3、一致性 9/9。原門檻 44/45 與 40/45，保持不變。嚴苛漏 `refresh token`、`state lock`。前一輪同樣合成檔嚴苛為 42/45。 |
| FAIL | 獨立原始 ASR，合成語音，Azure MAI 2.5 | 乾淨 44/45、CER 4.0%、speaker accuracy 96.3%。嚴苛 42/45、CER 6.8%、speaker accuracy 97.0%，`node group` 漏掉，`Argo Rollouts`、`state lock` 命中。原始 ASR 的嚴苛三詞門檻未過。 |
| PASS | 音訊複核管線，合成語音，Azure MAI 2 | 12/12 請求成功，7 段 `agreement`、5 段 `needs_review`。嚴苛音檔有一項範圍警示。兩場都保留原文和複核證據，結果待覆聽。 |
| PASS | 固定逐字稿摘要語意，實際 LLM | 提示與規則修正後 5/5 通過。包含 EKS 範圍、否定、數字、負責人與期限。 |
| PASS | 引用結構與位置，實際 LLM 加固定案例 | 5 例共 70 個受查清單項，0 項缺引用、0 項越界。固定案例另斷言決策與待辦主張的段落、講者、時間及負責人與期限證據。70 項分數衡量引用結構，逐項人工核對語意引用仍待真人評測。 |
| SIMULATED | 反例、匯出與操作故障 | 摘要固定輸出 8/8 符合預期，含範圍擴大、數字與否定反轉。音訊模擬 4 組，包含格式錯誤。Notion 使用 HTTP 測試替身驗證權限、重試、同內容重跑、更新與 rollback；EKS 語音回歸使用實際合成波形與固定 ASR 回應。 |
| PENDING | 真人 30／60／120 分鐘及 Notion sandbox | 無已授權錄音及測試頁。範例 corpus 預檢回報三個窗口均缺件，Notion 腳本無授權時在網路操作前拒絕。 |
| PENDING | Nemotron 3.5 與 Cohere Transcribe 2 | 已核對規格及端點，現行 Azure ZDR 路由沒有可用的 OpenRouter 候選端點。 |

獨立 `eval/audio-benchmark.mjs --mode actual` 另以同一批合成音檔重跑，兩場各回傳 6 段證據，均維持 `needs_review`。下方成本與延遲列出原始 ASR、固定逐字稿摘要及應用 E2E 的用量。

## Phase 1 與 Phase 2 歷史差異

同一嚴苛合成音檔的全流程結果由 44/45 降至 43/45，差一個 `refresh token`。兩次原始逐字稿都漏該詞，Phase 1 校對補回，Phase 2 沒補回。兩次整份原始逐字稿雜湊不同，校對記錄皆為 `claude-opus-5-5`、medium。證據顯示差距出現在校對輸出，這兩次觀測無法單獨估算 ASR 波動、提示改動或 LLM 變異的貢獻。

兩次原始輸出都出現音訊參考沒有的「都」，校對後仍在。兩次 `node group` 都由後處理補回，`Argo Rollouts` 從原始結果便命中，`state lock` 都未補回。永久 EKS 回歸用 `eval/fixtures/eks-scope.mp3`，來源為 `eval/make-testset.sh` 的第 2 句合成語音。歷史 MAI 錯誤作為固定 primary，人工參考文字作為模擬 secondary，驗證 `needs_review` 和逐字稿保留。合成 capture-diff 的 EKS 與術語反例故意回報 FAIL，供確認報表能顯示兩類錯誤。

## 實際成本與延遲

P50/P95 用 nearest rank 計算。樣本少，僅代表這兩份合成輸入及固定逐字稿。用量成本為 API 回傳值，LLM gateway 本次未回傳可用成本。

| 階段 | 樣本數 | P50 | P95 | 總成本 USD |
|---|---:|---:|---:|---:|
| 獨立原始 ASR | 2 | 1.843 s | 2.026 s | 0.003639 |
| 應用 E2E 主要 ASR | 2 | 1.324 s | 2.758 s | 0.003639 |
| 應用 E2E 音訊複核 | 12 | 0.786 s | 1.439 s | 0.003167 |
| 獨立固定逐字稿摘要 | 5 | 14.447 s | 17.153 s | 未回傳 |

E2E 牆鐘時間 34 秒與 32 秒。實際檢查到新錄音、會議及 run JSON 為 `0600`，會議目錄為 `0700`。裁切暫存清除與垃圾桶到期由回歸測試確認。授權、執行指令、保存與回退條件見[交接文件](../audio-grounded-meeting-intelligence.md)。
