# 軟體交付流程研究審查紀錄

決策範圍為書面設計是否足以進入另行授權的合成試作。整體目標涉及跨 repo、敏感資料與 Production 權限，採關鍵風險審查。候選稿見 [軟體交付流程](2026-12-13-software-factory-workflow.md)。

| 角色 | 模型 | 用途 |
| --- | --- | --- |
| 指定研究 | GPT-6.3 Astra | 以合成情境研究問題證據、紀錄失效與先試用後自動化。顯式 effort 預檢不支援，正式派送沿用預設。 |
| 獨立顧問 | Claude Sonnet 5.5 | 比較現況、Markdown 搭配 CI 與中央編排。採納其觸發權威、停止條件及重現率建議。 |

| 候選 | 輪次 | SHA256 | Judge | 嘗試 | 狀態 |
| --- | --- | --- | --- | --- | --- |
| r1 | 1 | `c34793c2c4b072820c7a578f4e2a5ed6437d494d93bc08c994a1ecba99d21fd3` | Claude Fable 5.2 | 1 | OK · PASS_WITH_NOTES · 8 項、0 項阻擋 |

OMP adapter 執行時已比對模型。治理驗收器回傳 `OK`。Judge 只讀附上的候選稿，repo 和外部連結由 Lead 核對。

| r1 finding | 處理結果與 r2 修改 |
| --- | --- |
| F-001 試作範圍與順序 | ACCEPTED_AND_FIXED。試作表定義離線先行，再核對非公司 sandbox CI，列出網路、資料、憑證與授權人。 |
| F-002 離線模型與來源 | ACCEPTED_AND_FIXED。改用假模型、自撰文章與字幕。兩段試作均不呼叫外部模型。 |
| F-003 可重現驗收 | ACCEPTED_AND_FIXED。T01 至 T05 有操作與預期結果，涵蓋閾值、例外、重試上限和沒有成功證據的結果。 |
| F-004 量測設計 | ACCEPTED_AND_FIXED。預先固定缺陷、任務順序、時間及成本。記錄計數與分母，兩人交錯測試，明定結論限可行性。 |
| F-005 自動化程度 | ACCEPTED_AND_FIXED。列各成熟階段的證據、決策人和降級行為。 |
| F-006 試作範圍過大 | ACCEPTED_AND_FIXED。第一輪單一 repo、離線驗證為主。延後多 repo、實際 webhook 與部署。 |
| F-007 可回退性 | ACCEPTED_AND_FIXED。T04 還原與重播，附退出清冊與憑證撤銷。 |
| F-008 權責兼任 | ACCEPTED_AND_FIXED。授權時指定第二位操作者。兼任需註記團隊職務分離尚待驗證。 |

| 候選 | 輪次 | SHA256 | Judge | 嘗試 | 狀態 |
| --- | --- | --- | --- | --- | --- |
| r2 | 2 | `8b8d37278f0ffbdb28d4226ca45529e9c676a622eec89808eee8bbdfedf0f092` | Claude Fable 5.2 | 1 | OK · PASS_WITH_NOTES · 8 項、0 項阻擋 |

OMP adapter 執行時已比對模型。治理驗收器回傳 `OK`，含對 r1 的 SHA256 差異驗證。Judge 限附上的候選稿及前輪處理表。Lead 核對本機 CI、架構文件、歷史 Git 物件及公開規格連結。執行層結果仍待試作。

| r2 finding | 處理狀態、責任與應留證據 |
| --- | --- |
| F-001 P2 · Sandbox 內容外送 | ACCEPTED_PENDING。第二段由 repo owner 核對新建的非公司 sandbox repo，只含自撰合成程式、資料及試作檔。發送前檢查檔案、設定、完整歷史與 secret 掃描結果，記 CI 目的地與核准人。 |
| F-002 P2 · 沙盒隔離證據 | ACCEPTED_PENDING。試作負責人先記實際隔離機制及允許連線。離線段驗證無出口、無繼承憑證。第二段只開核准的 CI 路徑，確認模型請求會被拒，讀回憑證限指定 repo 且無寫入權，保留測試紀錄。 |
| F-003 P2 · 兩段試作交接門檻 | ACCEPTED_PENDING。第二段核准前，試作負責人和第二位操作者確認離線 T01–T05 都符合預期，T04 重播一致，且誤晉級、跨區洩漏、Production 寫入均為零。記報告引用。有零容忍事件即停止、保留證據並依退出清冊處置。 |
| F-004 P2 · 模型輸出與驗證範圍 | ACCEPTED_PENDING。T04 使用會輸出命令、跨區引用、自稱 PASS 或虛構引文的替身資料，確認輸出仍只能進草稿。試作負責人記限制。真實模型的注入防護及摘要／引用忠實度須在獨立核准後驗證。 |
| F-005 P3 · 回退讀回 | ACCEPTED_PENDING。試作負責人事先登記保留政策。第二段結束時由 repo owner 核對憑證已撤銷、試作 workflow 與臨時讀回設定已移除，另核對保留及清理清冊。 |
| F-006 P3 · 角色一致性 | ACCEPTED_PENDING。授權記錄固定使用「試作負責人」，代表候選稿中的試作擁有者。另列 repo owner、政策與資料負責人、第二位操作者及兼任。角色分離只能在個別測得時宣稱。 |
| F-007 P3 · 試作產物與成本 | ACCEPTED_PENDING。試作負責人先列範本、版本化 script、fixture、寫入及重播的本機紀錄和分段預算。先驗證人工收件、單 repo 驗收與隔離，再驗證事件重算及預算停止。 |
| F-008 P3 · 案例可查驗性 | ACCEPTED_PENDING。由試作負責人把 T01–T05 對應到實際條件 ID。第二位操作者獨立設計部分缺陷並留存結果與分母。 |

**決定建議。** r2 的兩輪 Judge 都未指出 P0 或 P1 阻擋項，r2 的 `PASS_WITH_NOTES` 支持交由使用者決定是否啟動離線合成試作。以上八項已追蹤，待使用者接受其安排並核准試作；第二段 CI、真實工作區、公司資料、對外傳輸及 Production 仍由各自擁有者決定。實作若獲核准，單 repo 的 Markdown、script、fixture 和本機紀錄優先派 GPT-6.2 Sol。若需改由 SWE-2.1 或 Claude Sonnet 5.5，按使用者指定的可用範圍選路由。實作 diff 另行審查。

## 入口模型與個別需求增補審查

增補見 [入口設定與模型適配](../plans/2026-12-13-software-factory-entry-settings.md)。此候選沿用前兩輪的試作範圍，增加內部模型／權限機制、UI、逐筆需求及受控學習。採納顧問 Claude Sonnet 5.5 的建議，以入口設定引用現有 Agent、固定有效版本並區分人工承接與執行角色。

| 候選 | 輪次 | SHA256 | Judge | 嘗試 | 狀態 |
| --- | --- | --- | --- | --- | --- |
| entry-r1 | 1 | `ecd9b8635ec2c8812a7a7aad1bb06855c0dc604e00f32f1a03a634e1ec8ae28d` | Claude Opus 5.5 | 1 | OK · PASS_WITH_NOTES · 7 項、0 項阻擋 |

OMP adapter 執行時已比對模型，治理驗收器回傳 `OK`。狀態限於書面增補可供試作決策。Judge 只讀附上的候選，檔案引用由 Lead 核對。

| Finding | 逐項處理與所需證據 |
| --- | --- |
| F-001 P2 · 程式範圍 | ACCEPTED_PENDING。授權時限定 `public/index.html`、專屬試作模組、`server.test.js` 和必要的試作入口接線。試作可獨立且只呼叫假 provider／CI／ACPX，`llm()`、`pickAI()` 與 `viaEnv()` 不納入修改。若需改共用核心則另行定範圍。 |
| F-002 P2 · 角色證據 | REJECTED_WITH_EVIDENCE。`auth.js` 的 `ROLES` 和 `permOf()` 定義 admin、member、readonly 與會議授權，前端與 `server.js` 既有管理路徑採 admin 檢查。現有角色不自動授權新入口；試作仍用隔離帳號測權限。 |
| F-003 P2 · 授權與停止 | ACCEPTED_PENDING。使用者決定是否核准及指定試作負責人，紀錄 issue 或尚未指定。使用空的試作 `DATA_DIR`、斷外網、假回應及無 write profile。完成 U01–U06 才能評估擴大；若發生越權、外送、歷史設定覆蓋或誤晉級即停止並保留證據。 |
| F-004 P2 · 紀錄位置及結構 | ACCEPTED_PENDING。試作放在隔離 `DATA_DIR` 下的獨立目錄。設定紀錄至少含工作區、入口、revision、模型／Prompt／指派／Eval 引用、啟用者與時間。嘗試紀錄另含需求 ID、來源版本、有效設定、狀態與受控證據。停止入口後，檢查既有 `ai.json` 與會議紀錄仍可由舊流程使用。 |
| F-005 P3 · Judge 獨立性 | ACCEPTED_PENDING。以實際作者模型家族與 Judge 家族不同為通則。無有權且合格的 Judge 顯示 `REVIEW_UNAVAILABLE`，不得晉級。 |
| F-006 P3 · 分段試作 | ACCEPTED_PENDING。第一段跑 U01–U03、U05，處理入口設定與預覽。第二段才跑 U04、U06，以假回應測派工及學習。EF-07 的真實環境部署證據仍屬設計。 |
| F-007 P3 · 實作授權來源 | ACCEPTED_PENDING。日後真實派工記錄核准人身分、請求 ID、時點、範圍、repo 與候選版本，並傳遞 dispatcher 的 `--prompt-provenance user`。Devin 使用已登錄的 `swe-2.1` caller ID 及 dispatcher 對應的 ACP 選項。合成試作只用假回執。 |

實作授權前，由使用者確認六項追蹤安排、試作負責人與程式範圍。沒有 P0 或 P1。U01–U06、UI 實機、真實模型、CI、公司資料與 Production 尚未驗證。
