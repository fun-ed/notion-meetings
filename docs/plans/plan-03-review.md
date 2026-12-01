# 階段 03　獨立審查與交付

建議沿用 Markdown 範本和現有工具，先用合成案例驗證工作流。這一階段處理獨立工程與產品審查、候選完整性與決策門檻。正式候選見 [工作流設計](plan-02-workflow-design.md)，現況與原始證據見 [探索紀錄](plan-01-discovery.md)。

## 候選與執行紀錄

| 候選 | SHA256 |
|---|---|
| `meeting-workflow-r1` | `9956cba971994f4d3c63c52c54d129068089c587aba680cc00d5028e554fec76` |
| `meeting-workflow-r2` | `e32f7d0b3019302432bdc9bbc83ec0d8e155b0a745d2bd3d3ece5f162240f8d2` |

| 角色 | 指定並由 ACP 回報的模型 | Fresh session | 結果 |
|---|---|---|---|
| 專案 Lead | `magpie/codex/gpt-6.2-sol` | 現行主工作階段 | 唯讀探索與候選設計 |
| 產品設計及獨立 UX Advisor | `magpie/claude/claude-fable-5-2` | `acpx-dispatch-60239-82545c0ac9e8` | 建議用現有範本當基準，依證據加入本機關聯。聚焦中斷續辦、來源跳轉和人工交接。 |
| 工程 Judge r1 | `magpie/claude/claude-opus-5-5` | `acpx-dispatch-69467-5f5efaeb79d2` | `REVISE`，三項 P1 涉及合成測試與真實資料邊界。 |
| 產品 Judge r1 | `magpie/codex/gpt-6.2-astra` | `acpx-dispatch-69468-726744e8e914` | `REVISE`，兩項 P1 涉及併發覆寫與人工交接可能揭露受限內容。 |
| 產品 Judge r2 | `magpie/codex/gpt-6.2-astra` | `acpx-dispatch-75254-957085d6dccf` | `PASS_WITH_NOTES`。確認兩項 P1 已在設計層關閉，適用於合成試用計畫。 |
| 工程 Judge r2 | `magpie/claude/claude-opus-5-5` | `acpx-dispatch-84940-ca233a3cd86e` | `PASS_WITH_NOTES`。確認三項 P1 已在設計層關閉。首次傳輸逾時，使用同一模型、r2 和 SHA 重試一次。 |

審查透過 `acpx-dispatch` 的 `persona-text`，每個角色各自使用無工具的獨立 session。只提供公開應用證據、合成情境、候選文字和必要的前輪 findings。模式、模型和 session 由 dispatcher 回報，候選 bytes 由 Lead 在本機比對。兩個 Judge 的顯式 effort 參數在預檢被拒絕，後續使用各自路由的預設值，模型維持原指定。每個 session 只送一個 prompt，第三方模型內部的運算回合未公開。

## 第一輪 findings 處理

| Findings | 嚴重度 | 處理結果 |
|---|---|---|
| 工程 F-01、F-03 | P1 | `ACCEPTED_AND_FIXED`。拆開合成技術驗證與正式資料核准，訂出來源、記錄及人員責任。真實資料核准前，測試限定合成筆記、合成或公開 repo。 |
| 工程 F-02 | P1 | `ACCEPTED_AND_FIXED`。定義隔離環境、瀏覽器及伺服器線路、假憑證、流量證據與無隔離時的離線退路。尚待工程實測。 |
| 工程 F-04、產品 F01 | P2、P1 | `ACCEPTED_AND_FIXED`。首輪指定一位記錄者及單一編輯視窗，存檔失敗時保留草稿並暫停交接。併發 revision 保護另由關聯方案驗證。 |
| 產品 F02 | P1 | `ACCEPTED_AND_FIXED`。以合成範例逐項檢查實際貼出的文字、標題、URL 和附件。讀者不明時暫留原處。 |
| 工程 F-05、F-06 | P2 | `ACCEPTED_AND_FIXED`。關聯方案列出可選 revision、舊資料無版本情境、降版往返測試、備份和回退前匯出。 |
| 工程 F-07、F-08 | P2 | `ACCEPTED_AND_FIXED`。列出擁有者、分享讀者、無權限者、管理員及 token 撤銷測試。試用預設以人工流程為核心，本機輔助需限制資料根目錄、命令及網路。 |
| 工程 F-09、F-10 | P2、P3 | `ACCEPTED_AND_FIXED`。工程觀測含環境、時間及來源。若以目前狀態交接，須重新查證。記錄同意與有權人確認採各自措辭。 |
| 工程 F-11、F-12、F-13 | P3 | `ACCEPTED_AND_FIXED`。定義基準任務、計時、視窗切換。列出 fork、mirror、無 remote、改名及 worktree 政策，指定候選 repo 對照與合成資料擁有者。 |
| 產品 F03、F04 | P2 | `ACCEPTED_AND_FIXED`。會議入口標記來源，零結果檢查另一個核准位置。範本取消示範待辦，另附合成記錄。 |
| 產品 F05 | P3 | `DEFERRED_WITH_OWNER`。線性快速操作及穩定 ID 已納入。試用負責人須先向參與者說明 DRI 是負責交接的直接負責人，並在實際介面測中文輸入、長連結、存檔回饋與窄視窗或放大後的複製。 |

產品 r2 F06 為 P3，`DEFERRED_WITH_OWNER`。試用負責人預先訂停止規則，回報所有嘗試、正確完成數、逾時及放棄。完成時間中位數僅從正確完成計算，60 秒案例未找對算失敗。此項列為執行驗收，凍結的 r2 候選維持原 bytes。

工程 r2 非阻塞事項也列為試用驗收。以下分級由 Lead 對應至本專案的 P2 和 P3。

| Findings | 嚴重度 | 處理結果 |
|---|---|---|
| N-01、N-02 | P2 | `ACCEPTED_PENDING`。試用負責人確認任何真實公司資料均須有 P1 核准，包含純文字。外部文本審查是設計工作，與試用環境的零外送驗收分開。審查前由責任人檢查輸入，試用流程不需要外部模型。 |
| N-03、N-04 | P2 | `DEFERRED_WITH_OWNER`。如有輔助代理或 app 路線，由試用負責人在隔離環境證明外部連線和 DNS 皆無成功，逐項記錄被阻擋的嘗試，並請具備權限、且未執行該測試的人複核。隔離或複核無法完成時使用純 Markdown。 |
| N-05 | P3 | `DEFERRED_WITH_OWNER`。試用負責人指定核准的證據存放位置及保留期限。資料擁有者及安全權責人保管正式核准紀錄。 |

## 驗證層級

- `VERIFIED`。現況依公開應用程式、架構記錄及本機 Git 結構查核。以合成 Markdown 走一次工單 ID 回找與續辦，確認空白範本沒有假待辦、已合併 PR 可與待驗證工程狀態並存。使用專案 Marked 解析 Markdown 結構、表格及兩個 Mermaid 程式碼區塊。核對文件連結目標、變更範圍及空白差異。
- `PARTIALLY VERIFIED`。Notion CLI 的本機 help 證明基本頁面命令存在。讀寫資格、目的頁面可見範圍、格式相容性、同步冪等性和資料保留須用核准的測試 workspace 驗證。
- `NOT_TESTED`。沒有啟動應用、查詢正式部署、跑真實使用者研究或測螢幕閱讀器、Mermaid 畫面及瀏覽器流量。文件的改善門檻是試用假設，沒有測得的節省幅度。現有資料的保存跡象也不能推論日常操作頻率。
- `HUMAN_DECISION_REQUIRED`。先指定試用負責人與權威筆記位置。若要開始實施或處理真實資料，由資料擁有者和安全權責人先核准各資料用途、傳輸、存取、保留和共享範圍。

## 下一個決策

先用合成案例演練日常會議、跨 repo 決策和 DRI 交接，依設計門檻驗證正確性，再量測會前搜尋、中斷續辦與人工切換。只有驗證後仍有明確查找摩擦，才提案新增可選 repo 關聯。Notion 自動發佈、跨工具同步、新索引服務、TUI 及新資料庫都延到有使用證據時再評估。

**最終狀態 `PASS`**。工程與產品獨立審查皆對同一 r2 回傳 `PASS_WITH_NOTES`。本機已重算候選 SHA 並核對審查回傳。此判定限於可交由使用者決定是否啟動合成試用的書面規劃。真實資料、正式實施、對外發布與生產作業仍各自需要授權。
