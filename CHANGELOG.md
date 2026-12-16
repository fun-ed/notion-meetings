# Changelog

Dates use Taiwan time (GMT+8). See [design decisions](docs/decisions.md) and [evaluation reports](docs/research/) for details.

## 0.17.0 (2026-12-16, GMT+8)

### Meeting diagram diagnostics

- Match each Magpie image generation request to its result in the server terminal using `requestId`. Requests include the method, endpoint, source, redacted headers, model, image settings and prompt length. Successful responses report HTTP status, elapsed time and PNG byte count.
- Distinguish HTTP failures, network errors, timeouts, invalid JSON and invalid PNGs. The logs separate the upstream HTTP status from the status returned to the browser. They omit credentials, prompt text, image data and raw error messages.
- Added the Software Factory workflow, proposed intake settings and design review to the project documentation.

### Verification

- All 267 tests passed. Mocked image requests covered success, HTTP 429, connection failure, timeout, malformed JSON, invalid PNGs and log redaction. No live image generation was performed.
- The macOS arm64 executable passed startup and embedded UI checks. Synthetic audio tests recognized 45 of 45 terms on clean audio and 42 of 45 on noisy audio. The noisy run missed `node group`, `OAuth` and `CodeRabbit`.
- Checked the sidebar version, light and dark themes and viewer restrictions. Verified the architecture and SHA-256 checksum of all five executables. Only macOS arm64 was run locally.
- Phase 4.1 remains pending for real recordings, human listening checks and live Notion export.

## 0.16.0 (2026-12-16, GMT+8)

### Meeting scope and summaries

- Exclude speakers, set start and end times for each recording, and add breaks with a custom resume time or a 5, 10 or 15 minute preset. The transcript and the next summary use the same selection. Turns that cross a boundary are excluded in full. You can restore the full transcript at any time.
- Follow a citation to the recording, a line in My Notes or a note image. Summaries can use recognized text from note images. Decisions and action items still require transcript evidence.
- Inserting an image in My Notes or Summary now sends it to the configured meeting model for recognition and may incur charges. Failed requests leave the image available for retry. Private review images are sent only with the question.
- Keep custom instructions when switching tabs and reuse submitted instructions for later summaries. The glossary editor now has more space and a visible focus border.
- Reopen saved meeting diagrams to zoom, download a PNG or copy Markdown with an embedded image. Private diagrams stay in their original review conversation.

### Transcription and review

- Upgrade the default transcription model to `microsoft/mai-transcribe-2.5`. Transcription uses Azure with zero data retention and no fallback. Shared glossary terms require approval before transmission.
- Save processing history, check summary claims against their sources and prevent duplicate summary requests. Evaluate transcription and summaries independently. [Verification report](docs/research/meeting-intelligence-reliability-verification.md)
- Protect manual Notion exports with exact region matching and a write journal. Concurrent edits can still race with a write. Phase 4.1 remains **NO-GO** for production use. The noisy audio test exposed a scope error, and real meeting recordings, human listening checks and a live Notion page still need verification. [Acceptance report](docs/research/2026-12-11-release-blocker-verification.md)
- Enable `VIDEO_REQUIREMENTS=1` to try private requirements and project planning from transcribed media. Review cited requirements before adopting a plan in your personal Factory Trial workspace. The trial is off by default.

### Dependencies and verification

- Updated `@anthropic-ai/sdk` to 1.21.0, `marked` to 18.4.2, `jsdom` to 31.3.0 and `jdx/mise-action` to v5.6.2. The npm audit reported no known vulnerabilities.
- All 267 tests passed. The macOS arm64 executable passed startup and embedded UI checks. It recognized 45 of 45 terms in clean synthetic audio and 44 of 45 in noisy audio, missing OAuth. Both recordings kept all nine speaker assignments and produced no Simplified Chinese characters.
- Verified the architecture and SHA-256 checksum of each executable. The macOS x64, Linux arm64, Linux x64 and Windows x64 binaries have not been run locally.

## 0.15.0（2026-11-19，GMT+8）

- 摘要、我的筆記及會議檢討可選檔、貼上剪貼簿圖片或貼上 Base64。支援 PNG、JPEG、WebP，每張最多 700 KB。
- 摘要與筆記的圖片和辨識結果跟隨會議分享。會議檢討可附圖提問或直接辨識，圖片只保存在本人對話中。辨識使用目前會議選用的模型。
- 摘要與私人檢討回合新增「產生會議圖」。Magpie 模式使用內建提示詞與 `codex/gpt-image-2.6-flare` 出圖，可預覽及下載 PNG。私人圖只取用本人選定回合的問答。
- 驗證：65 項測試通過。瀏覽器已驗證三個頁籤的圖片插入、權限與私人問答隔離，以及兩個會議圖入口的預覽與下載。摘要和私人檢討都用合成資料實測 Flare API 出圖成功。
- 執行檔以 Bun 1.4.4 建置。五個平台的檔案架構與 SHA-256 均已核對。macOS arm64 實際啟動並確認內嵌介面與版本，使用真實 Magpie 端點從合成摘要和私人檢討各產生一張 PNG。其餘四個平台完成交叉編譯與檔案驗證。
- 兩組合成音檔分別通過轉錄回歸。乾淨音檔命中 45/45 個術語，嚴苛音檔命中 41/45。部分重跑遇到 OpenRouter 429 限流。

## 0.14.0（2026-11-18，GMT+8）

- 刪除會議（D-030）：會議先移到「🗑️ 垃圾桶」，30 天內可以還原或永久刪除，超過 30 天自動永久刪除。刪除後會議不出現在列表、搜尋與待辦，分享連結也會失效。只有建立者與管理員能刪除；處理中的會議不能刪除。刪除後下方會出現「復原」按鈕。
- 刪除入口：側欄每場會議的「⋯」選單（重新命名、移到垃圾桶）、會議頁權限列的「移到垃圾桶」，以及會議紀錄表格的勾選批次刪除。
- 按「新會議」後什麼都沒改就離開，不再留下「無標題會議」。
- 驗證：`npm test` 63 項全過，新增伺服器測試（垃圾桶、還原、永久刪除、30 天清除、空白草稿、權限、分享連結失效）與介面測試（離開空白草稿只送一次清除）。在瀏覽器以合成資料操作側欄改名、刪除與復原、批次刪除、垃圾桶還原與永久刪除、空白草稿清除，亮色、暗色都看過；一般成員只看得到自己會議的刪除入口。
- 執行檔：用 Bun 1.4.4 建置 5 個平台。darwin-arm64 的 `smoke-binary.sh` 第一次跑時，嚴苛音檔 FAIL（術語 35/45，講者 8/9）；這版沒有改動轉錄、校對或摘要程式碼，重跑後三行都是 PASS：啟動與內嵌介面正常；乾淨音檔術語 45/45、講者 9/9；嚴苛音檔術語 43/45（漏 OAuth、refresh token）、講者 9/9。嚴苛音檔的結果每次不完全相同，需要再觀察。其他 4 個平台只確認檔案架構，沒有實際執行。

## 0.13.0（2026-11-18，GMT+8）

- 介面排版：內文改為 16px、行高 1.7，逐字稿每列加大間距與行高；按鈕、側欄、屬性列、表格與卡片的內距加大，卡片加上淺陰影（亮色、暗色各一組）。頁面左右留白隨視窗寬度調整。
- 所有按鈕、連結、下拉選單與摺疊標題都有鍵盤焦點框；屬性列在輸入時也會顯示底色。系統開啟「減少動態效果」時停用動畫與轉場。觸控裝置的按鈕與側欄連結加大點擊範圍。
- 手機（700px 以下）：會議列表等表格改為左右捲動，不再超出畫面；標題縮小避免截斷；Agent 說明文字不再從字中間斷行。
- 新會議：建立後自動選取標題，可以直接輸入名稱。會議頁右上角顯示「儲存中…／已儲存 hh:mm／儲存失敗」，欄位存檔失敗不再沒有提示。
- 標籤與參與者：按 Enter 加入後，焦點留在輸入框，可以連續新增；可用逗號一次加多個；輸入框是空的時候按 Backspace，會移除最後一個。標籤下方列出其他會議用過的標籤，點一下就能加入。
- 講者：改成每位講者一張卡片，顯示段數與發言時間；姓名可從參與者與名錄選，「併入…」改名為「合併到另一位…」，合併前會確認段數。重繪後焦點留在原本的輸入框，用 Tab 就能逐位命名。
- 改段落講者：選取中再點另一段的名字，就能擴大範圍，手機不需要 Shift；顯示選了幾段；「其他人…」改成直接在列上輸入姓名，不再跳出對話框；Enter 套用、Esc 取消。
- 驗證：`npm test` 61 項全過；以合成會議在 1440×900 與 390×844 檢查會議列表、會議頁、摘要與逐字稿，亮色、暗色都看過。在瀏覽器實際操作新會議標題、標籤（逗號、既有標籤、Backspace）、講者範圍改名與合併確認；檢視權限帳號的標籤輸入、既有標籤、講者姓名與合併選單都已鎖定，也不能點名字改講者。
- README 的會議頁、逐字稿（暗色，含範圍改講者）、待辦事項截圖以合成資料重拍。
- 執行檔：用 Bun 1.4.4 建置 5 個平台。`smoke-binary.sh` 測 darwin-arm64，三行都是 PASS：啟動與內嵌介面；乾淨音檔術語 45/45、講者 9/9；嚴苛音檔術語 43/45（漏 OAuth、refresh token）、講者 9/9。darwin-x64、linux-arm64、linux-x64、windows-x64 只確認檔案架構正確，沒有實際執行。

## 0.12.0（2026-11-10，GMT+8）

- 加寬會議內容與 Markdown 閱讀區，增加段落、錄音 section 與檢討回合的間距。重新設計頁籤的選取狀態、焦點與手機排列，支援方向鍵、Home／End 切換。
- 檢討的提示詞設定、完整問題與回答回合可展開收合，預設展開最新回合；問題也支援 Markdown，維持私人圖片不載入與過期引用防護。
- 底部待辦改為可收合，支援依負責人／完成狀態分類，以拖曳把手或上下箭頭調整並儲存優先序。沿用既有 actions 與 edit 權限，保留完成狀態及引用，儲存失敗不改動原順序。
- 更新摘要後，相同事項與負責人保留既有優先序與完成狀態，引用採用新摘要；新增事項附加於後，已刪除的事項不補回。重複事項逐筆對應，更換負責人不會沿用原負責人的完成狀態。規則與驗證見 [實作計畫](docs/plans/2026-11-10-preserve-action-priority.md)。
- 管理後台的團隊術語、Benchmark、模型與 Agents 改為可展開／收合，預設收合。更新術語或儲存設定後保留展開狀態，收合時仍可儲存完整模型與 Agent 設定。
- 修正新增／刪除 Agent 時，Skills 被轉成字串而造成重繪失敗；收集表單時維持逐行的 Skills 陣列。
- 驗證：完整 `mise exec -- npm test` 61 項全過，新增摘要重跑後保留順序／完成狀態、引用更新、新增／刪除／更換負責人與重複事項測試；既有安全 Markdown、收合、頁籤、拖曳、權限與跨會議測試均通過。瀏覽器以合成資料確認真實拖曳、重新整理後保留順序、手機上下移動、唯讀 API 403、亮／暗色及 390px 無水平溢出。README 四張截圖均使用合成資料。
- 摘要更新邏輯的合成流程回歸：乾淨與嚴苛音檔均 PASS，術語各 45/45、0 簡體、講者一致性 9/9、講者分離 3/3；摘要保留辨識不清的待確認資訊。本項使用隔離資料，不代表本機 150 詞試行清單的品質評測。

## 0.11.1（2026-11-10，GMT+8）

- 修正私人會議檢討權限：有會議 view 權限即可提問與清除本人對話，包含 comment 與 readonly 帳號。筆記、摘要、逐字稿及待辦的修改仍需 edit；提問使用既有 AI 設定並產生模型用量與費用。
- 同步調整模型完成、用量儲存與對話追加時的權限檢查，保留無權存取時的 404、處理中撤銷權限、內容變更及私人資料隔離防護。檢視者提問不會觸發共享筆記儲存。
- 驗證：`mise exec -- npm test` 53 項全過，新增 view、comment、readonly 的提問／清除與前端控制測試，並確認共享修改仍回 403、無會議權限時不呼叫模型。
- 五個平台執行檔已重建並核對架構與 SHA256SUMS。macOS arm64 的版本、內嵌 HTML／Markdown 與完整 smoke 通過：乾淨音檔 45/45、嚴苛音檔 41/45，兩者 0 簡體、講者一致性 9/9、講者分離 3/3；嚴苛音檔仍漏掉 node group、threshold、勞退及自提。其他四個平台僅交叉編譯，未實際執行。
- 最終 macOS 執行檔以虛構 readonly 帳號成功完成真實 AI 提問及清除對話，確認本人資料隔離、共享修改仍回 403，亮色與暗色顯示正常。現有 README 截圖的擁有者操作畫面未變。

## 0.11.0（2026-11-10，GMT+8）

- 新增「會議檢討」私人多輪 Q&A，依目前會議的筆記、摘要、逐字稿、待辦與關鍵字回答，可在尚無媒體的筆記草稿中使用。內建自由提問、會議回顧、工作反思、專案里程碑、IC 成長與循序推進六組有來源提示詞，可修改並另存為本人版本。個人規劃包含近期練習、小範圍試行與回饋後擴大影響；方法來源與界線見 [研究紀錄](docs/research/2026-11-10-meeting-review-prompts.md)。
- 檢討與個人提示詞依帳號隔離，不隨會議分享，不寫入原摘要或正式待辦。提問與清除需 edit，唯讀者不能發送 AI 請求。回答區分會議事實、推測與建議；會議內容改變時標示舊回答過期，停用舊引用跳轉，處理中變更則要求重新提問。私人回答不自動載入外部圖片。
- 修正 section「播放」只選取而不開始播放的行為。現在點各部分即可切換並播放，播放器上方標明部分編號與名稱，已選取但暫停時不再誤標為「目前播放」。保留引用的選檔與時間跳轉行為，同一段重新繪製仍保留播放器與速度。
- 摘要、筆記預覽與留言共用 Marked 的 CommonMark／GFM 解析及 DOMPurify 安全過濾，支援表格、巢狀清單、待辦、參照連結、自動連結、刪除線、圖片及程式碼區塊。Action Items 的事項文字使用行內 Markdown。原始 HTML 顯示為文字，危險連結會移除；原始資料保持不變。
- 新增複製摘要、筆記、全部逐字稿及各 section 逐字稿。摘要與筆記複製顯示後的純文字，表格保留文字欄位，待辦保留勾選符號；逐字稿沿用 section 順序與目前顯示模式，包含時間和講者。唯讀帳號也能複製，剪貼簿拒絕時會提示手動複製。
- 摘要引用仍可切換到對應 section 播放，程式碼中的 `[n]` 不會變成引用，引用範圍保留顯示文字。待辦依事項與負責人對應既有 action，保留儲存的完成狀態；程式碼中的待辦範例維持程式碼顯示。相同事項與負責人的重複項目依既有順序對應。
- 新增本機 `/markdown-runtime.js` 靜態資產與執行檔內嵌支援，不依賴 CDN。`smoke-binary.sh` 加入內嵌 Markdown 程式的一致性檢查。
- 會議處理改為單一入口，依狀態顯示「轉錄並產生摘要」、「產生摘要」、「更新摘要」或「重新產生摘要」。有待處理內容才強調主要按鈕，已有轉錄結果才提供「全部重新轉錄」。
- 複製按鈕移到摘要、我的筆記及逐字稿各自的工具列；各部分的複製按鈕移到逐字稿標題旁。統一「簡述／摘要」、「我的筆記」與「待辦事項」名稱，隱藏空的用量列，產生資訊改為可展開查看。
- 手機側欄預設收合，展開時以疊層顯示，不壓縮主內容；導覽或按 Escape 後收起，保留桌面偏好與鍵盤焦點。窄版逐字稿將時間、講者和內容分行。
- 驗證：`mise exec -- npm test` 45 項全過，涵蓋處理按鈕各狀態與手機導覽偏好；最後的可見連結焦點修正另跑 12 項 UI 測試通過。建置與 smoke 腳本語法檢查通過。瀏覽器確認剪貼簿內容、待辦儲存、引用跳轉、草稿自動儲存及唯讀複製，修改 API 仍回 403。亮色、暗色與 390px 手機版均已檢查，手機主內容由 150px 恢復為 390px，並確認側欄導覽、Escape 及鍵盤焦點。
- 以虛構帳號與合成資料更新會議頁、逐字稿及待辦事項三張 README 截圖。
- 先前介面調整階段以臨時 macOS arm64 執行檔確認 HTML 與 Markdown 程式一致，並確認唯讀帳號可顯示與複製 Markdown，修改 API 回 403、待辦控制停用。最終跨平台建置與驗證另列於下方；0.10.0 的既有辨識限制仍保留於該版紀錄。
- 相依套件更新：`@anthropic-ai/sdk` 0.135.0 → 1.7.0、`marked` 18.1.3 → 18.2.0，同步更新 `package-lock.json`。SDK 呼叫保留 `anthropic-version: 2023-06-01` 與 API key 的 `x-api-key` 標頭，維持自訂端點相容性；只有 auth token 時仍使用 Bearer。停用選用的 OpenTelemetry，缺少金鑰時直接回報錯誤，不啟用 SDK 新增的自動憑證搜尋，遵守 D-021。
- 相依套件更新驗證：`mise exec -- npm test` 46 項全過，新增本機 SSE 測試，涵蓋串流、用量、既有 API 版號、fallback 參數、後台金鑰、環境變數 API key、auth token，以及缺少金鑰時不發送請求。macOS arm64 執行檔建置完成，已確認版本、內嵌 HTML 與 Markdown 程式均符合目前來源。
- 相依套件更新的語音回歸：嚴苛音檔 PASS，術語 42/45、0 簡體、講者一致性 9/9、講者分離 3/3。乾淨音檔前兩次在轉錄階段出現連線／逾時／回應格式類錯誤；使用者回報防火牆阻擋後重跑，26 秒完成並 PASS，術語 45/45、0 簡體、講者一致性 9/9、講者分離 3/3。驗收門檻維持原設定。人工比對仍發現乾淨音檔把「調到 70%」辨識成「降到 70%」，摘要也沿用調降語意；嚴苛音檔漏掉 401、勞退、自提，HPA 門檻亦辨識不清，摘要將相關內容標為待確認。
- 首次升版至 0.11.0 後，46 項測試再次全過，macOS arm64 執行檔回報 0.11.0，內嵌 HTML 與 Markdown 程式符合當時來源；後續新增檢討與播放器修正的最終驗證如下。
- 最終驗證：`mise exec -- npm test` 52 項全過。涵蓋私人資料隔離、提示詞保存、唯讀 403、上下文與失敗處理、同時提問／清除、權限撤銷、會議變更與延遲回應的過期引用防護，以及 A → B → A 播放、速度保留與播放失敗提示。獨立原始碼檢查指出的引用競態已修正，延遲 GET／POST 回歸測試通過。
- 使用正式版 Bun 1.4.4 建置 macOS arm64／x64、Linux arm64／x64、Windows x64 五個執行檔，架構與 SHA256SUMS 均已檢查。macOS arm64 最終執行檔的啟動、版本與內嵌資產檢查通過；完整 smoke 的乾淨音檔 PASS（36 秒、45/45）、嚴苛音檔 PASS（34 秒、43/45），兩者 0 簡體、講者一致性 9/9、講者分離 3/3。嚴苛音檔仍誤聽 OAuth／refresh token，HPA 門檻與健保用詞亦有缺漏，摘要保留待確認資訊；正式門檻未調整。其他四個平台僅交叉編譯，未實際執行。
- 最終 macOS 執行檔內已用合成會議完成真實模型 Q&A 與追問，確認個人提示詞、對話重新整理後保留、不同帳號看不到彼此內容、readonly 可播放但提問回 403，以及私人檔案權限 600。亮色、暗色與 390px 版面已檢查，更新三張 README 截圖並新增私人檢討截圖，全部使用虛構帳號與合成資料。

## 0.10.0（2026-11-10，GMT+8）

### 新增

- 新增會議會先建立草稿，還沒有音訊或影片也能直接寫 Markdown 筆記。筆記自動儲存，支援標題、清單、核取方塊、連結、引用與程式碼區塊預覽；原始 HTML 不執行。
- 同一頁可依加入順序上傳多段音訊或影片，每個檔案是一個可命名、上移與下移的 section。相關的不同會議可整理在一起，逐檔播放與下載。
- 上傳後由使用者手動產生會議筆記。轉錄依 section 排序，保留分界與各自的時間軸；講者編號分開配置。已轉錄內容可重用，明確選擇重新轉錄才全部重跑。
- section 排序同步維持逐字稿引用的對應；筆記與 section 變更會提示摘要尚未更新。新功能沿用會議編輯權限，舊單檔資料及上傳 API 保持相容。
- 上傳中切換頁面時，完成回應只更新仍在檢視的會議；逐字稿在發言空檔或缺少結束時間時維持同一 section 最近一段的高亮。筆記儲存失敗會保留暫存內容並提示，仍可切換頁面。

### 驗證

- `mise exec -- npm test` 38 項通過。涵蓋草稿與 Markdown 筆記保存、唯讀與私人會議權限、多檔與排序白名單、同時啟動處理的 409、獨立講者編號、既有轉錄重用、單筆與複合引用重排、新 section 插入前方時留言引用不移錯，以及摘要期間修改筆記的過期提示。另測上傳中切頁、發言空檔與缺少結束時間的高亮、儲存失敗仍可切頁。API 測試使用假的轉錄與 LLM 回應，不呼叫外部服務。
- 瀏覽器實際確認筆記自動儲存與重新整理、Markdown 預覽、一次上傳 MP3 與 MP4、命名、排序保存、分檔 Range 播放與引用跳轉。唯讀帳號能看預覽，修改筆記、上傳與排序均回 403。亮色、暗色與窄版介面已檢查；以虛構帳號與合成資料更新會議筆記與 section 逐字稿兩張截圖，保留原本的 Action Items 截圖。
- 兩個短合成媒體 section 實際轉錄與整體摘要完成，時間軸從各自的 00:00 起算，講者編號沒有混用。即使筆記的議程先寫 A 再寫 B，調整 section 為 B、A 後，摘要仍依 B、A 呈現；再產生摘要後的轉錄呼叫仍為 2 次，確認重用既有逐字稿。
- 在最終後端重跑 `eval/e2e.py`，`server.js` 的 Git blob 為 `e0d96f085f1051cad79e7a2927a403bdc50427fa`。乾淨音檔 PASS，術語 45/45、講者一致性 9/9；嚴苛音檔完成處理但 FAIL，術語 34/45、講者一致性 7/9，未達既有門檻。嚴苛逐字稿漏掉 EKS 發言，並誤聽 OAuth、CI 與勞退片段，摘要將多處辨識不確定內容標為待確認。0.9.0 已記錄嚴苛音檔未達門檻，但本次未做舊版同檔對照，不據此判定本功能造成退步；沒有降低門檻或將回歸標成通過。目前沒有已凍結的真實 benchmark 案例。

### 執行檔與發布限制

- 使用正式 Bun 1.4.4 建置 macOS arm64／x64、Linux x64／arm64、Windows x64 五個執行檔，架構與 `SHA256SUMS` 核對通過。只有 macOS arm64 實際執行，其餘四個平台未做執行期測試。
- macOS arm64 的啟動訊息、API 版本與內嵌介面一致性檢查通過。乾淨合成音檔 PASS，術語 45/45、講者一致性 9/9；嚴苛音檔 FAIL，術語 37/45、講者一致性 7/9。`smoke-binary.sh` 整體 exit 1，未宣稱完整回歸通過，也未調降門檻。
- 在 0.10.0 執行檔確認 Markdown 筆記、多檔上傳、section 命名與排序、兩段媒體實際轉錄與摘要，以及亮色／暗色介面。側欄顯示 v0.10.0；唯讀帳號可看筆記預覽，修改筆記、排序與上傳均回 403。
- 本版保留上述嚴苛音檔辨識限制。Markdown 預覽尚不支援表格與巢狀清單；多 section 會議尚不支援 benchmark。舊單檔會議可繼續使用，新增的多 section 會議需以 0.10.0 或後續版本開啟。

## 0.9.0（2026-10-23，GMT+8）

### 新增

- 管理後台新增「測試轉錄連線」，terminal 可執行 `mise exec -- node server.js --debug-transcription`。共用診斷會檢查 API key 額度、ffmpeg 與 1 秒靜音加團隊術語的 ZDR 轉錄請求，不傳送會議錄音。
- 轉錄錯誤依 HTTP status 提供排查訊息，顯示在會議網頁與 terminal。紀錄模型、音訊大小、術語數、耗時與可用的 request ID，不輸出 key、音訊、術語內容或上游原始回應。連線與解析失敗也記錄用量。

### 修正

- MAI／Azure 的 phraseList 實測最多接受 200 個術語，201 個即回 400。正式轉錄與診斷共用上限，以會議術語優先，超量在 terminal、診斷及會議用量明細顯示略過數量。資料與校對術語清單不刪減。

### 驗證

- `mise exec -- npm test` 29 項全過。新增診斷成功與失敗、400／401／402／413／429／503 提示、斷線、敏感資訊保護、管理員權限、正式上傳失敗訊息，以及 0／199／200／201／220／500 個術語的邊界測試。
- 實際執行 CLI 與 Firefox 管理後台診斷，都正確顯示供應商 429 限流，金鑰仍有可用額度。亮色、暗色訊息可讀且不溢出；一般成員與 readonly 的 API 測試回 403。
- 修正後的 Firefox 合成會議頁確認「每次呼叫明細」顯示略過術語的警告，亮／暗色皆可讀，警告以 HTML 跳脫顯示。
- `eval/e2e.py` 乾淨音檔 PASS，45/45 術語；嚴苛音檔被上游 429 擋下，整體回歸未通過。修正後以 220 個人工團隊術語重跑，確認實際送出 200 個並記錄超量警告，乾淨音檔仍 PASS；嚴苛音檔仍被 429 擋下。未重送原始會議錄音；目前無已凍結的真實 benchmark 案例。
- 相依套件檢查：`npm audit --omit=dev` 回報 0 個已知漏洞；`npm outdated` 顯示 Anthropic SDK 可跨主版本升至 1.1.0，本版保留 0.135.0，未變更依賴與鎖檔。
- 短合成語音的間隔對照：0／45／200 個術語回 200，201／220 個回 400，實際詞與人工詞皆可重現超量拒絕。這與另遇到的 429 限流是不同問題。

### 執行檔驗證與已知限制

- 使用正式 Bun 1.4.4 建置五平台執行檔，`SHA256SUMS` 與實際檔案架構檢查通過。只有 macOS arm64 實際執行，其餘四平台未做執行期測試。
- macOS arm64 通過啟動、版本與內嵌介面檢查；乾淨合成音檔兩次皆為 45/45 術語、9/9 講者一致性。嚴苛音檔雖處理完成，卻只有 34/45、36/45 術語與 7/9 講者一致性，未達 40/45 與 9/9 的發布門檻。
- 用與 GitHub 已發布校驗值相符的 0.8.0 執行檔對照，同一份嚴苛音訊也只有 36/45、7/9，漏掉相同發言。45 個術語的測試請求已核對與 0.9.0 的 JSON 內容等價；未發現新版術語上限修正造成辨識退步的證據。
- 漏句已存在於供應商的完整 `text` 與 `segments`，不是 OpenCC、校對或介面刪除。關閉分講者、整體 loudnorm 與單句切片都未恢復目標發言。保留加速、帶通、回音、音量與編碼，只移除粉紅噪音，原始術語辨識由約 31/45 回到 42/45，分段由 8 段回到 9 段，漏掉的 EKS 發言恢復。
- 這將目前失敗縮小到嚴苛音訊的噪音與目前轉錄服務的辨識能力，不能直接歸因於供應商改版。測試集每次生成的粉紅噪音沒有固定 seed；本次未取得上次發布使用的同一份音訊與雜湊，無法做歷史同檔對照。無噪音控制組只供診斷，不替代正式嚴苛測試、不降低評分門檻。
- 候選執行檔的 Firefox 亮／暗色與版本顯示通過；非擁有者為 view，修改會議與執行管理員診斷均回 403。
- 發布決定：使用者已知情同意在保留上述辨識限制的情況下發布 0.9.0；未調降測試門檻，也未將失敗的嚴苛音檔回歸標成通過。

### 文件

- 英文與繁中 README 加入轉錄診斷功能、執行方式、費用與驗證範圍；架構文件記錄診斷 API 與用量欄位。
- 專案 Serena 記憶同步診斷入口與安全邊界，不保存會議資料、實際額度或單次上游錯誤。
- 新增兩頁原生 `docs/architecture.drawio` 與兩張內嵌圖資料的 PNG，涵蓋元件、資料邊界、正式轉錄、診斷與 200 個術語限制，圖檔一併納入 Git。XML、PNG 嵌入資料、draw.io 實際渲染與目視檢查通過。


## 0.8.0（2026-10-22）

### 新增

- **團隊知識接進轉錄與術語校對**（D-025）：`knowledge.json` 的術語進 MAI `phraseList` 與校對，別名與常見誤聽送進術語校對；會議參與者的名字進 `phraseList`。
- **術語校對的 diff 驗證**（D-025，可靠度計畫第 4 項）：只保留改成術語與加【?】的改動，其他改動逐處還原，並在 `usage` 記 `rejected`。

### 驗證

- `npm test` 26 項全過。新增：diff 驗證的接受與還原情況、別名格式。
- 三段真實會議（43～51 分鐘）實測，見 [docs/research/2026-10-22-team-knowledge-correction.md](docs/research/2026-10-22-team-knowledge-correction.md)：加上誤聽別名後，已知誤聽的殘留從 6 降到 1、從 20 降到 2。
- `eval/e2e.py` 三次全部 PASS（乾淨 45/45；嚴苛 43、41、44/45）。同一份 MAI 輸出比較校對：舊 43、42、43，新 43、43、44。
- 執行檔：5 個平台用官方 Bun 1.4.4 建置，`SHA256SUMS` 核對通過；`scripts/smoke-binary.sh` 測 macOS arm64，三行 PASS（啟動與內嵌介面、乾淨 45/45、嚴苛 45/45）。其他 4 個平台沒有實際執行。
- 介面沒有改動，沒有另外做瀏覽器測試；側欄版本由 smoke 檢查的 `/api/auth/me` 涵蓋。

### 文件

- 新增 [團隊知識與品質引導計畫](docs/plans/2026-10-22-team-knowledge-quality.md)：團隊知識分團隊、Agent 自動建議、摘要台灣用詞檢查、術語維護流程。
- README（英文、繁中）說明團隊知識也用在轉錄與校對；準確度總表加上 D-025 的結果。

## 0.7.1（2026-10-21）

### 修正

- **摘要的控制列移到上方**：「指示」、「語言」、「重新產生摘要」、「由 … 產生」與「自訂指示」從摘要下方移到分頁標籤正下方，不必捲到長摘要的最後才能重新產生；分隔線改在控制列下緣。

### 驗證

- `npm test` 24 項全過。
- 執行檔：5 個平台用官方 Bun 1.4.3 建置，`SHA256SUMS` 核對通過；`scripts/smoke-binary.sh` 測 macOS arm64，三行 PASS（啟動與內嵌介面、乾淨 45/45、嚴苛 44/45）。其他 4 個平台沒有實際執行。
- 介面（執行檔＋瀏覽器）：控制列在摘要內容上方；亮色、暗色都正常；只有檢視權限的帳號看得到摘要，控制列的按鈕隱藏。

## 0.7.0（2026-10-21）

讓團隊知識自動帶入每場會議，並讓逐字稿更好讀。

### 新增

- **逐字稿精簡顯示**（D-023）：預設隱藏呃、嗯、欸等語助詞，只有語助詞的段落不顯示；段落編號與存檔內容不變，可以關閉。
- **團隊知識檔**（D-024）：`DATA_DIR/knowledge.json` 記錄術語的意思、別名與常見誤聽，以及團隊流程；不論選哪個 Agent，摘要都會帶入。檔案不進 git，格式錯誤時略過並印出警告。
- **啟動時檢查 LLM 金鑰**：用 `npm run start` 啟動、預設模型拿不到金鑰時，終端機會印出警告，提示改用 `start:magpie` 或 `start:litellm`。以前要等到摘要失敗才會發現。

### 驗證

- `npm test` 24 項全過。新增：啟動警告的三種啟動方式、精簡顯示的規則、知識檔的格式與錯誤輸入。
- 執行檔：5 個平台用官方 Bun 1.4.3 建置，`SHA256SUMS` 核對通過；`scripts/smoke-binary.sh` 測 macOS arm64，三行 PASS（啟動與內嵌介面、乾淨 45/45、嚴苛 44/45）。其他 4 個平台沒有實際執行。
- 端對端（一場 40 分鐘的內部會議，複製到暫存 `DATA_DIR`，經 magpie 重新轉錄與摘要）：
  - 團隊術語加上術語校對後，22 處已知誤聽（例如 Cognito、FQDN、MongoDB 的錯誤寫法）全部修正；校對改了 469 段中的 64 段，另標了 53 個【?】。
  - 錄下送給模型的請求：只有摘要那一次帶 `<team_knowledge>`，校對與講者建議沒有帶。摘要沒有把知識檔裡會議沒提到的內容寫進去。
  - 已知風險：術語表變大後，校對有兩處直接換成術語表的詞、沒有標【?】（例如把一個聽不清的詞改成 image 供應商名稱）；可能是對的，但屬於推測。`raw` 有保留，可以對照。
- 介面（執行檔＋瀏覽器）：側欄顯示 v0.7.0；精簡顯示預設開啟，469 段隱藏 51 段，關閉後全部顯示並記住設定；亮色、暗色都正常；一般成員只有檢視權限時，標題、講者與術語輸入都鎖定，精簡與原始辨識切換仍可用。
- 實際啟動：沒有 LLM 環境變數時印出警告（原始碼與執行檔都會），設定 magpie 的環境變數時不印。

## 0.6.1（2026-10-21）

依 v0.6.0 的外部 review 修正（[docs/plans/2026-10-21-next-steps.md](docs/plans/2026-10-21-next-steps.md)）。

### 修正

- **重疊的輸出片段被重複計算**：兩個標籤蓋同樣 5 秒時，漏掉的語音算成 0%（應為 50%）；同一個標籤重複兩段時，正確率算成 200%。改成先把時間軸切成互不重疊的時間片再累加，正確率不會超過 100%。
- **`start:litellm` 可能沿用舊 key**：後台曾替「沒填 Endpoint 的 OpenAI 模型」存過 key 時，會把那把 key 送到公司 LiteLLM。現在 `LLM_PROVIDER=openai` 而且模型沒有自己的 Endpoint 時，一律用啟動時的 key。
- **空的 LLM 回應被當成成功**：OpenAI 相容端點回傳空內容或沒有 `choices` 時，摘要會空白卻顯示完成。現在空回應視為暫時性錯誤並重試，最後仍失敗就讓會議顯示失敗；Anthropic 路徑也一樣。

### 新增

- **benchmark 整體分數依時長加權**：各場的講者正確率與 CER 依參考語音時長加權，長會議的份量較重。
- **更完整的設定指紋**：加入校對的 effort、端點主機雜湊、校對提示雜湊、每場會議術語雜湊；只存雜湊，不存 key 或完整網址。
- **GitHub Actions（手動觸發）**：在 Actions 頁面按 Run workflow，或執行 `gh workflow run ci.yml`。會跑單元測試、用 Bun 1.4.3 建置 5 個平台、核對 `SHA256SUMS`，並實際啟動 Linux x64 執行檔確認版本與內嵌介面。推送時不會自動執行；不放任何憑證，真 API 的回歸測試仍在本機手動執行。

### 驗證

- `npm test` 21 項全過。新增：重疊與重複片段的計分、`start:litellm` 的金鑰順序、空回應的重試（先 503、再空內容、第三次成功）。測試的重試間隔縮短，整體從約 2 秒變成 0.7 秒。
- 執行檔：5 個平台用官方 Bun 1.4.3 建置；`scripts/smoke-binary.sh` 測 macOS arm64，三行 PASS（乾淨 45/45、嚴苛 42/45、講者 9/9）。其他 4 個平台沒有實際執行；CI 的 Linux x64 啟動檢查要手動觸發後才會跑。
- 發版後補測：
  - `npm run start:litellm` 接公司 LiteLLM，先在後台故意存一把錯的舊 key，Opus 的連線測試仍用啟動時的正確 key 回 OK；`eval/e2e.py` 乾淨 45/45、嚴苛 42/45、講者 9/9，兩項 PASS。
  - 手動觸發 CI（`gh workflow run ci.yml`）：單元測試、5 個平台建置、`SHA256SUMS` 核對、Linux x64 執行檔啟動全部成功。

## 0.6.0（2026-10-21）

公司 LiteLLM 實測與一鍵切換（D-022，報告見 [docs/research/2026-10-21-litellm.md](docs/research/2026-10-21-litellm.md)）。

### 新增

- **`npm run start:litellm`**：從 `~/.config/litellm/base_url`、`~/.config/litellm/key` 讀端點與 key，所有內建模型（含 Claude）的校對、摘要、講者建議都經公司 LiteLLM。端點與 key 不進 repo。執行檔改設 `LLM_PROVIDER=openai`、`OPENAI_BASE_URL`、`OPENAI_API_KEY`。
- **記錄 LiteLLM 的實際費用**：`x-litellm-response-cost` 記進每次呼叫的用量；會議頁與後台的費用欄不再只限轉錄。
- 預設仍用 magpie（`npm run start:magpie`）。內建 GPT 模型 ID 維持 magpie 的名稱（`codex/gpt-6.1-sol`、`codex/gpt-6-luna`）；`start:litellm` 會自動去掉 `codex/` 這類前綴，換成 LiteLLM 的名稱，不用手動修改。上限依 LiteLLM 的 `/model/info` 改成 1.05M／64K。
- README（英文、繁中）新增「改用公司 LiteLLM」的步驟與「模型搭配」表：每個模型在 magpie 與 LiteLLM 的 ID、適合的用途與實測結果。

### 修正

- **benchmark 的講者正確率會高估**（外部 review 指出）：原本只要重疊最多的輸出段配對正確，就把整段參考時長算成正確；例如 10 秒的發言只被輸出覆蓋 1 秒，也算 100%。現在只計實際重疊而且配對正確的時間，另外列出漏掉的語音比例；跨越 15 分鐘邊界的發言會拆開計算；講者配對改用匈牙利演算法，取整體最佳的一對一組合。之前算出的真實錄音「講者 100%」作廢。
- 模型連線測試第一次失敗、重試成功時，顯示的是失敗那次的用量；改成顯示最後一次。

### 驗證

- `npm test` 20 項全過。新增：`LLM_PROVIDER` 的切換規則、費用標頭的記錄。
- 公司 LiteLLM：
  - 232 個模型；Opus／Sonnet 5.5、gpt-6.1-sol、gpt-6-luna 都能呼叫，也都接受 `reasoning_effort`。
  - 沒有 gateway 注入的提示；`/model/info` 可以取得上限。
- `npm run start:litellm` 不改任何設定跑 `eval/e2e.py`：乾淨 45/45、嚴苛 42/45、講者 9/9；每場都記到實際費用。
- 轉錄模型（`gpt-4o-transcribe-diarize`、`gpt-4o-transcribe`、`whisper-1`）都不達標，轉錄維持 OpenRouter。
- 啟動腳本確認不會把 key 印出。
- 執行檔：5 個平台用官方 Bun 1.4.3 建置；`scripts/smoke-binary.sh` 測 macOS arm64，三行 PASS（乾淨 45/45、嚴苛 42/45、講者 9/9）。其他 4 個平台沒有實際執行。
- benchmark：新增測試涵蓋「1 秒覆蓋 10 秒發言＝10%」「跨視窗拆開」「最佳配對優於貪婪配對（61.1% 對 38.9%）」；每次執行記錄設定指紋，後台顯示。
- [benchmark 標準](docs/research/2026-10-21-benchmark-standards.md) 新增「各設定的準確度總表」。
- 文件同步：架構文件更新講者計分與設定指紋；`meetings-dev`、`stt-research` skill 補上新的計分規則、準確度總表與 LiteLLM 轉錄的評測方式；`CLAUDE.md` 與 README 指向計畫總覽與準確度總表。

## 0.5.0（2026-10-21）

LLM 改用使用者設定的端點，以 OpenAI 相容為主（D-021，計畫見 [docs/plans/2026-10-21-llm-endpoints.md](docs/plans/2026-10-21-llm-endpoints.md)）。

### 新增

- **OpenAI 相容端點**：模型的 provider 選「OpenAI 相容（LiteLLM）」，就經 `/chat/completions` 呼叫公司 LiteLLM、magpie 或 OpenAI。用量的 tokens、快取讀取與耗時都會記錄。
- **LLM Endpoint 與 API key**：每個模型可以在管理後台設定 Endpoint 與 API key。key 只存在本機 `data/secrets.json`（權限 600），同一個 Endpoint 的模型共用，介面只顯示末四碼；也可以改用環境變數。
- **讀取模型**：從端點的 `GET /models` 列出模型 ID 讓管理員挑選。
- **gpt-6.1-sol、gpt-6-luna**：內建設定，預設停用。`npm run start:magpie` 會同時設定 `OPENAI_BASE_URL`、`OPENAI_API_KEY` 指向 magpie。
- **各用途的模型**：術語校對與講者建議可以各自指定模型，摘要依會議的 Agent。
- **自動重試**：LLM 遇到 429、5xx、串流截斷等暫時性錯誤時，自動重試 2 次。0.4.0 截圖時遇到的摘要失敗就是這種錯誤。

### 驗證

- `npm test` 20 項全過。新增：
  - 用量換算、暫時性錯誤判斷、Endpoint 對應的 key、各用途的模型選擇。
  - 用假的 OpenAI 相容伺服器實測：API key 不會出現在任何回應裡、`secrets.json` 的權限是 600、讀取模型清單、送出存起來的 key、遇到 503 會重試一次後成功。
- magpie 實測：
  - 讀到 86 個模型。sol 與 luna 的連線測試都回 OK（2.3 秒、1.5 秒）。
  - 用 `eval/e2e.py` 讓整條流程改用 OpenAI 模型：
    - 校對 luna、摘要 sol：乾淨 44/45、嚴苛 39/45，FAIL。
    - 校對與摘要都用 sol：乾淨 45/45、嚴苛 42/45，PASS；校對 10～13 秒、摘要約 15 秒。
  - 逐句檢查嚴苛音檔：sol 把「Postres」直接改成術語表裡的 Postgres（原文是 OAuth），沒有標【?】。詳見 [docs/research/2026-10-21-openai-models.md](docs/research/2026-10-21-openai-models.md)。預設模型維持 Opus 5.5。
- 執行檔：5 個平台用官方 Bun 1.4.3 建置；`scripts/smoke-binary.sh` 測 macOS arm64，三行 PASS（乾淨 45/45、嚴苛 43/45、講者 9/9）。其他 4 個平台沒有實際執行。
- README 的 3 張截圖用虛構名字重拍；README 沒用到的 15 張舊截圖已從 repo 移除。管理後台的模型表格用 Camofox 確認顯示正常。

## 0.4.0（2026-10-21）

學習迴圈 P1～P3（D-020，設計見 [docs/plans/2026-10-21-learning-loop.md](docs/plans/2026-10-21-learning-loop.md)）。

### 新增

- **團隊術語**：會議的術語自動累積成團隊術語，之後每場轉錄都併入 MAI 術語清單與 Claude 校對。逐字稿分頁可以「加入團隊術語」；管理後台「學習」區塊可以新增、停用、刪除。
- **文字系統檢查**：中文會議的逐字稿出現韓文或日文假名時（MAI 偶爾把 platform 聽成「플랫폼」），自動標【?】。
- **講者建議**：摘要時另外請 Claude 依點名線索（「謝謝 X」「還給 X」「X 這張」）建議匿名講者是誰。只能用參與者、名錄人員與 Y leader 的名字，附上依據的行號，按「套用」才改名。
- **Benchmark**：擁有者把校正好的會議「凍結為 benchmark」。管理員在後台執行時，會用目前的設定重跑每場凍結的會議，計算時間加權的講者正確率、每 15 分鐘的講者漂移、CER、術語命中與【?】數量，並保留歷次結果。

### 文件

- [docs/research/2026-10-21-benchmark-standards.md](docs/research/2026-10-21-benchmark-standards.md)：驗收標準、benchmark 指標定義，以及已測過的錄音長度、人數、語言與模型。
- [docs/plans/2026-10-21-llm-endpoints.md](docs/plans/2026-10-21-llm-endpoints.md)：下一步計畫。讓使用者自行設定 OpenAI 相容端點與 API key（LiteLLM 為主），並適配 gpt-6.1-sol、gpt-6-luna；已實測 magpie 上兩個模型可以呼叫。

### 驗證

- `npm test` 18 項全過。新增：術語合併、文字系統偵測、講者建議清理、CER、講者正確率（含漂移）、術語命中，以及學習 API 的權限與 benchmark 前置條件。
- 三段內部會議錄音（站立會議 18 分、DRI 交接 13 分、架構討論 11 分；內容不進 repo）：
  - 站立會議不填會議術語，只靠團隊術語，Bastion、cron job、Istio、EKS、runbook、GoAlert 都直接聽對；架構會議的韓文被標【?】。
  - 三場都產生講者建議，並附依據行號。發現「Ken 大大」被硬配成 Kenny 後，修正候選名單與規則，再跑一次就不再出現這個錯誤建議。
  - 凍結三場後執行 benchmark：2 分 47 秒、$0.071。參考答案未經人工校正，講者 100%、CER 0，只代表重跑穩定。
  - Camofox：按「套用」後講者改名、建議消失；管理後台列出團隊術語與 benchmark。
- 5 個平台的執行檔用官方 Bun 1.4.3 建置。`scripts/smoke-binary.sh` 測 macOS arm64：啟動、版本、內嵌介面 PASS；跑了兩次（第二次是改掉文件裡的真實人名、重新建置之後），乾淨都是 45/45；嚴苛分別是 42/45 與 40/45，第二次剛好壓在門檻 40，漏的術語每次不同（OAuth、refresh token、CI；node group、threshold、OAuth、勞退、自提）。兩次都 0 簡體、講者 9/9。其他 4 個平台沒有實際執行。
- 移除文件、測試資料與介面範例中的真實人名，改成虛構名字。之前已推送的 0.2.0～0.3.x commit 仍含有這些名字。
- 重拍 README 的會議頁與逐字稿截圖（合成資料）時，嚴苛音檔的摘要遇到 magpie 回報上游串流被截斷，整場變成失敗；重新產生摘要後恢復。自動重試已列入 reliability 計畫。

## 0.3.2（2026-10-21）

依外部程式碼 review 修正三項，其餘排入 [docs/plans/2026-10-21-reliability.md](docs/plans/2026-10-21-reliability.md)。

### 修正

- **即時字幕的隱私**（D-019，取代 D-009）：錄音時原本會自動啟動瀏覽器語音辨識，Chrome 預設把音訊送到雲端，違反 D-008 的 ZDR 邊界。現在預設關閉，勾選才啟用；只用本機辨識（`processLocally`），必要時下載本機語言包；不能在本機辨識就不顯示，不改用雲端。
- **同一場會議的並行寫入**：`update()` 改為每場會議排隊執行，暫存檔名每次不同。留言、AI 用量、分享授權、段落講者改用函式 patch，在佇列裡依最新內容計算，不再先讀檔再寫入。
- **講者評分**：`eval/e2e.py` 原本只要求三種聲音的多數標籤不同（`voices_separated`），講者中途飄掉也會 PASS。現在還要求 `spk_consistent` 全對。

### 驗證

- `npm test` 17 項全過。新增並行寫入測試：同時送 20 則留言和兩個不同欄位的 PATCH，全部保留，也沒有殘留暫存檔；這個測試在舊程式上會失敗。
- 講者評分：以一個聲音在第 3 句飄到另一個標籤的例子確認，`voices_separated` 仍是 2/2，`spk_consistent` 是 2/3，新條件會判 FAIL。
- 回歸測試（原始碼、magpie）：乾淨 44/45、嚴苛 42/45、0 簡體、講者 9/9，兩項 PASS；摘要、待辦與 3 筆用量都經由佇列寫入。
- 即時字幕（Chromium 156，headless）：預設不勾選，勾選會記住。headless 無法取得麥克風權限，所以在頁面直接呼叫 `startCaptions()` 並模擬錄音狀態：未勾選時不建立辨識器；真實 Chrome 回報 `unavailable` 時只顯示說明、不啟動；替換成回報 `available` 的辨識器時以 `processLocally = true` 啟動；回報 `downloadable` 時先 `install()` 再啟動。沒有用實體麥克風在有本機語言包的 Chrome 上測過。

## 0.3.1（2026-10-21）

### 新增

- **版本與 repo 固定在側欄左下角**：顯示 `notion-meetings v<版本>`、`github.com/fun-ed/notion-meetings` 與「版本紀錄 →」；GitHub 有較新的 Release 時改成「⬆ 有新版」。
- **發版檢查腳本** `scripts/smoke-binary.sh`：用暫存資料夾啟動執行檔，檢查版本與內嵌介面，再跑 `eval/e2e.py`，結束後清掉暫存資料。`meetings-dev` skill 寫入完整的建置與發版測試步驟。
- **README 改版**：精簡成正式版，英文 `README.md` 與繁中 `README.zh-TW.md` 兩份，截圖只放 3 張（會議頁、逐字稿、Action Items），並用 0.3.1 重拍。詳細維護步驟移到 skills（`meetings-dev` 的例行維護、`stt-research` 的 DeepInfra 金鑰設定）。
- **計畫檔加上日期**：`docs/plan.md` 改名為 `docs/plans/2026-10-20-roadmap.md`；之後的計畫用 `docs/plans/YYYY-MM-DD-<主題>.md`。

### 修正

- 原始碼更新後，伺服器還沒重啟就重新整理頁面時，新介面拿不到 `/api/auth/me` 的版本資訊，登入後會卡在登入畫面。現在介面會略過版本區塊，照常登入。

### 驗證

- 用 0.2.1 的伺服器搭配新介面，重現使用者回報的情況。修正後登入會直接進到個人設定，側欄正常，只是沒有版本區塊。
- `npm test` 17 項全過。
- 5 個平台的執行檔都用官方 Bun 1.4.3 建置。用 `scripts/smoke-binary.sh` 測 macOS arm64 執行檔：啟動、版本、內嵌介面都 PASS；`e2e.py` 乾淨 45/45、嚴苛 44/45（漏 OAuth）、0 簡體、3/3 講者。其他 4 個平台沒有實際執行。
- Camofox：側欄左下角顯示版本、repo 網址與版本紀錄連結，位置貼齊視窗底部。
- 截圖用的執行檔又跑一次 `e2e.py`：乾淨 45/45、嚴苛 45/45，兩項 PASS；執行中的內嵌介面與 `public/index.html` 完全相同。

## 0.3.0（2026-10-21）

### 新增

- **校正講者**：點逐字稿段落的名字，可以把這一段或一整段範圍（Shift＋點另一段，或輸入「第 __ 到 __ 段」）改成其他講者、參與者或新的人；「併入…」把整個講者合併到另一位。
- **版本與 repo 連結**：側欄底部顯示 `notion-meetings v<版本>`，連到 GitHub repo 與 Releases；瀏覽器每次登入查一次 GitHub 最新 Release，比目前版本新就顯示「⬆ 有新版」（查不到時只顯示連結）。
- **手動參與者**：會議屬性的「參與者」可以加入沒發言的人，也能移除；參與者會帶出團隊與 Y leader，也會列進摘要提示。
- **摘要重新對齊**：改過講者或參與者後，摘要與 Action Items 上方提示「重新產生摘要」；重跑後待辦負責人與團隊用新的名字。
- **下拉選單與統一寫法**：個人設定的團隊、Y leader，會議的標籤與參與者，都會列出既有的值；大小寫或空白不同時改成既有的寫法，團隊成員與群組成員也一樣。

### 修正

- 會議頁的「AI 用量」明細表太寬時撐出版面；現在留在內容欄內，可以橫向捲動。

### 驗證

- `npm test` 17 項全過（新增 `reassignSpeakers`、參與者、`summaryStale` 測試）。
- Camofox（獨立的測試資料夾與虛構資料）：
  - 用量表在 1100 px 視窗內不再超出內容欄。
  - 把第 3 段改成名錄裡的 Ryan 後，參與者與團隊多出 Ryan／Platform team，並出現重新產生提示。
  - 「併入…」可以把 Ryan 併回 Leo；輸入 `kenny ` 存成 `Kenny`，標籤 `platform` 不會重複產生。
  - 個人設定：`platformteam`、`ann  lee`、`mia, LEO , ryan` 分別存成 `Platform team`、`Ann Lee`、`Mia, Leo, Ryan`。
- 實際用 Claude（magpie）重新產生摘要：把「我這週補 IRSA 權限」改給 Kenny 後，待辦負責人從 Leo 改成 Kenny（Platform team），`summaryStale` 清掉。
- `npm test` 17 項全過（另含 `/api/auth/me` 回傳版本與 repo）。
- 5 個平台的執行檔都用官方 Bun 1.4.3 建置（SHA256 驗證過）。本機 mise 的 Bun 是 canary（1.4.4-canary），canary 無法下載其他平台的執行環境，所以不用它交叉編譯。
- 用 macOS arm64 執行檔跑 `eval/e2e.py`：乾淨 45/45、嚴苛 45/45、0 簡體、3/3 講者，兩項 PASS。
- Camofox 操作執行檔：範圍選取（Shift＋點）把第 7～8 段一起改成阿哲；輸入段號可以擴大範圍，「取消」會關閉選取；側欄顯示 `notion-meetings v0.3.0`。
- 重拍 4 張 README 截圖：會議頁、逐字稿（暗色，含範圍選取）、AI 用量、個人設定。其他截圖沒有重拍，底部還沒有版本連結。

## 0.2.1（2026-10-21）

### 新增

- **單一執行檔**（D-017）：`npm run build` 用 `bun build --compile` 打包 macOS arm64／x64、Linux x64／arm64、Windows x64，產生 `dist/` 與 `SHA256SUMS`。介面內嵌在執行檔裡；執行檔的資料預設存在 `~/.notion-meetings`；啟動時印出版本與資料位置。

### 驗證

- 原始碼在 Bun 1.4.3 下直接執行：介面、註冊、上傳、錯誤處理、搜尋都正常。
- macOS arm64 執行檔（87 MB）從其他資料夾啟動：內嵌介面正常，資料寫到 `~/.notion-meetings/<日期>/<id>/`，14 個 Agent 都有載入。
- 用執行檔跑 `eval/e2e.py`：乾淨 45/45、嚴苛 43/45、0 簡體、3/3 講者，兩項都 PASS。
- `npm test` 16 項全過（Node 執行原始碼的行為不變）。

## 0.2.0（2026-10-21）

### 新增

- **Notion 風格介面**（D-010）：工作區側欄、「會議紀錄」資料庫表格、有屬性欄的會議頁、AI 會議筆記區塊（摘要／筆記／逐字稿分頁）。
- **Action Items**：從摘要的待辦行解析成 `actions`，可勾選並與會議頁同步；預設依會議分組、可收合，也能依團隊、負責人、Y leader 分組，並用文字、標籤、團隊、Y leader 篩選。
- **會議屬性與搜尋**（D-011）：時間、地點、摘要、標籤；伺服器端搜尋支援多關鍵字 AND、簡繁互通，以及 `tag:` `who:` `team:` `leader:` `group:` `type:` `after:` `before:` 與片語；逐字稿結果可跳到該句。⌘K／Ctrl+K 開啟。
- **播放**：倒退／快轉 10 秒、1×／1.2×／1.5×／2× 速度（會記住），逐字稿依播放位置以藍框標示並自動捲動。
- **成員與團隊**（D-012）：CSV 名錄、講者與待辦負責人自動對應團隊與 Y leader（含自由文字負責人），講者改名時會自動提示名錄裡的名字。
- **帳號與權限**（D-013）：
  - 登入、登出；第一個帳號是管理員；管理員、成員、唯讀三種角色。
  - 會議權限分為私人、檢視、留言、編輯。
  - 需登入、可撤銷的分享連結；會議留言。
  - 個人資料：團隊、Y leader、成員、常合作群組，會合併進名錄。
  - 管理後台：註冊開關、角色、重設密碼、分享連結。
- **模型與 Agent**（D-014）：
  - 管理後台可設定模型：endpoint、API key 環境變數、context window、輸出上限、effort、附加提示，並可做連線測試。
  - 內建 14 個會議 Agent，可開關、自訂、指定模型與 effort、掛 SKILL.md。
  - 每場會議可選 Agent，摘要會註記是哪個 Agent、模型與 effort 產生的。
  - 送出前會檢查內容是否超過 context window。
- **亮色／暗色模式**。
- **時間一律 GMT+8**（D-016）：日期資料夾、依日期統計、預約時間都以 Asia/Taipei 計算；新寫入的時間戳記帶 `+08:00`；介面所有日期時間固定顯示台灣時間（24 小時制），不受瀏覽器或伺服器時區影響。
- **錄音依日期分資料夾**：`data/<上傳日期>/<id>/`，以 id 查找；舊的 `data/<id>/` 在啟動時自動搬移。
- **AI 用量紀錄**：每次轉錄（音訊秒數、OpenRouter 實際費用）、術語校對、摘要、連線測試（輸入、輸出、快取讀寫 tokens、模型、effort、耗時，失敗也記）寫入 `meeting.usage`；會議頁顯示明細，管理後台依項目、模型、日期彙總。
- **側欄可縮放**：拖曳右緣調整寬度（180～480 px，雙擊恢復 240）、「«」或 ⌘\ 收合；整個介面固定貼齊視窗，高度一定鋪滿（修正部分瀏覽器 `100vh` 算得比視窗短，下方留白的問題）。

### 驗證

- `npm test`：14 項全過。
  - 純函式：待辦解析、屬性驗證、查詢解析、搜尋排序與篩選、名錄解析與對應、模型與 Agent 選擇、context window 檢查、skill 讀取。
  - 整合測試：帳號、角色、權限、留言、分享連結與撤銷、重設密碼、登入鎖定、跨來源拒絕、個人資料合併、模型與 Agent 管理 API。
- `eval/e2e.py` 回歸（已改成先登入）：乾淨 45/45、嚴苛 43/45（漏「勞退」「自提」）、0 簡體、3/3 講者，通過門檻。
- Camofox 實際操作：
  - **登入與角色**：以管理員和成員兩個帳號登入；成員在「留言」權限的會議中，標題鎖住、「重新轉錄」隱藏、待辦不能勾，但可以留言。
  - **分享連結**：讓成員從「檢視」升為「編輯」。
  - **暗色模式、搜尋、播放同步**：搜尋時簡體「延迟」可以找到繁體「延遲」；切到 1.5 倍速並跳到 33 秒時，第 5 段亮起。
  - **Agent 摘要**：Opus 連線測試回應「OK」，約 2.8 秒。把會議改成「AWS EKS 升級」Agent（Sonnet 5.5）並掛 SKILL.md 後，摘要多了「升級計畫」「Skill 檢查」，沒討論到的項目標成「未討論」。
- 側欄：Camofox 在 1000×1300 視窗中，側欄與主內容高度都是 1300；拖曳到 330 px 後放開即停止跟隨；收合、重新整理後仍收合，⌘\ 展開，雙擊右緣恢復 240 px。
- 用量：實際跑一場（含校對）記到 轉錄 70 秒音訊 $0.0019、校對與摘要的 tokens 與耗時，連線測試也有紀錄；後台彙總 4 次、42.2 秒。發現 magpie 會自動快取，`input_tokens` 只有 2，所以介面改以「總輸入＝輸入＋快取讀＋快取寫」呈現。
- 資料夾：新會議存在 `data/2026-10-21/<id>/`；測試涵蓋舊資料夾搬移後仍可用 id 讀取。實際資料搬移前已完整備份到 `~/temp/notion-meetings-data-backup-20261021071346`。
- `npm test` 16 項全過（含 GMT+8：UTC 17:44 算成台北隔天、`+08:00` 與舊 `Z` 時間戳記一起正確排序）。
- 18 張 README 截圖全部以 0.2.0 重拍（Camofox，合成資料與虛構帳號）。
- **已知限制**：magpie 不會轉送 Anthropic MCP connector 的 `mcp_servers`，實測請求被默默丟掉，所以 remote MCP 尚未支援（docs/plans/2026-10-20-roadmap.md）。

## 0.1.0（2026-10-20）

### 新增

- 本機復刻 Notion AI Meeting Notes：錄音或上傳、分講者逐字稿、Claude 摘要（範本、自訂指示、輸出語言、`[n]` 引用）、手寫筆記、錄音下載。
- 轉錄流程（D-003～D-006）：OpenRouter `microsoft/mai-transcribe-2`（ZDR、分講者、術語清單），接著用 OpenCC `s2twp` 轉成台灣繁體，再由 Claude 只修術語、不確定處標【?】，並保留原始辨識結果。
- `eval/` 評測工具、決策與架構文件、`meetings-dev` 與 `stt-research` skills、Serena 記憶。

### 驗證

- 轉錄模型實測（docs/research/2026-10-20-stt-evaluation.md）：只有「MAI＋術語＋OpenCC＋嚴格校對」的組合達到台灣繁中加術語的基準。
- 回歸測試：乾淨 45/45、嚴苛 44～45/45、0 簡體、3/3 講者。
