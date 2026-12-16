# 架構

為什麼這樣設計，見 [decisions.md](decisions.md)。程式碼：`server.js`（路由與處理流程）、`auth.js`（帳號、session、權限、名錄合併，D-013）、`ai.js`（模型設定、Agent、context window 檢查、skills，D-014）、`public/index.html`（介面）。

可編輯架構圖：[architecture.drawio](architecture.drawio)，含「0.9.0 架構總覽」與「0.9.0 轉錄與摘要流程」兩頁。圖中的轉錄術語上限、診斷與安全邊界以本文和程式碼為準。

![0.9.0 元件與資料邊界](images/architecture-overview.png)

![0.9.0 轉錄與摘要流程](images/architecture-pipeline.png)

兩張 PNG 均內嵌 draw.io 圖資料，可預覽或開啟編輯；原生 `.drawio` 主檔也一起保留在 repo。

Phase 3 的 [可編輯架構圖](images/meeting-intelligence-reliability.drawio) 將高風險原音複核連到處理歷史與 Notion 匯出檢查。部署政策與驗收見 [Audio-grounded Meeting Intelligence 交接](audio-grounded-meeting-intelligence.md)。

## 處理流程

```text
瀏覽器
  ├─ 錄音：MediaRecorder（webm/opus 或 mp4），即時字幕預設關閉，勾選後只用本機 Web Speech 辨識（D-019）
  └─ 新增會議：POST /api/meetings（JSON）建立草稿，可先儲存 Markdown 筆記
        │  POST /api/meetings/:id/sections?filename&title（body 是檔案本身，依序上傳）
        ▼
server.js  create() / appendSection()
  data/<YYYY-MM-DD>/<id>/recording-<sectionId>.<ext>   每個 section 的原始檔
  data/<YYYY-MM-DD>/<id>/meeting.json                 筆記、section 順序與轉錄結果
        │  使用者命名、排序後 POST /api/meetings/:id/summarize
        │  processMeeting(id)，背景執行
        ▼
  transcribing  依 section 順序處理尚未轉錄的檔案；每個檔案 ffmpeg → 單聲道 16 kHz 48 kbps mp3
                → OpenRouter microsoft/mai-transcribe-2.5
                  provider.zdr=true，azure.diarization，azure.phraseList（有術語時）
  （zh-TW 或自動偵測為中文）
                → OpenCC cn→twp，每段 text 轉台灣繁體；raw 保留原文
  correcting    （有術語時）Claude 依 [n] 逐行只修術語，不確定加【?】；knowledge.json 的別名與常見誤聽一起送；
                keepTermEdits() 逐處比對，不是改成術語或加【?】的改動還原（D-025）
  summarizing   依會議的 Agent 選模型與 effort（ai.pickAI），系統提示＝基本規則＋模型附加提示＋Agent 提示＋skills；
                先檢查 context window，再產生 Markdown 摘要（[n] 指向逐字稿行號），記錄 summaryBy
  done | error
```

前端每 2 秒輪詢 `GET /api/meetings/:id`，直到狀態不是 `transcribing`、`correcting` 或 `summarizing`。使用者正在輸入時，輪詢不會重畫頁面。

**摘要驗證與逐字稿證據**

OpenRouter 只允許 Azure ZDR 路由。每次處理在會議資料夾的 `runs/<uuid>.json` 保存本次轉錄的原始、OpenCC 正規化、TCP 別名對齊及術語校對結果，以及摘要實際讀取的逐字稿快照、摘要、驗證與用量。摘要重跑沿用已轉錄的 section，`transcriptSources` 記錄可追溯的來源 run。

`GET /api/meetings/:id` 回傳最新 `summaryRunId` 和 `validation`。只有擁有者可用 `GET /api/meetings/:id/runs` 列出歷程，並用 `?id=<run-uuid>` 讀取原始快照。證據引用原 run 的 section、行號、講者與起訖秒數。後續重新排列或改講者不會覆寫歷史。

`POST /api/meetings/:id/summarize` 支援選填 UUID `Idempotency-Key`。同一帳號、會議和 key 重送相同設定只讀回目前狀態。換參數重用 key 回 409。重跑時使用新的 key。

[可編輯架構圖](images/meeting-intelligence-reliability.png) · [驗證與維運](meeting-intelligence-reliability.md)

新介面先建立 `draft`，筆記輸入停止 500 毫秒後儲存，也可按「儲存筆記」。唯讀使用者直接看預覽。加入檔案不會自動呼叫 AI，使用者按「產生會議筆記」後才開始。舊的原始檔 `POST /api/meetings?filename=...` 仍保留上傳後自動處理的行為。

摘要、筆記與留言共用 Marked 的 CommonMark／GFM 解析及 DOMPurify 安全過濾，支援表格、巢狀清單、待辦、參照連結、圖片與程式碼區塊。Action Items 的事項文字使用同一套行內解析。原始 HTML 顯示為文字，危險連結由 DOMPurify 移除。摘要引用只處理一般文字，不改寫連結與程式碼中的 `[n]`；待辦依事項與負責人對應儲存的 action，保留勾選狀態。

瀏覽器從本機 `GET /markdown-runtime.js` 載入解析器與過濾器，不使用 CDN。`ui-assets.js` 共用載入邏輯供伺服器、建置與測試使用。摘要、筆記可複製顯示後的純文字；逐字稿可複製全部或指定 section，沿用目前的原文／精簡顯示，保留 section 順序、時間與講者。唯讀使用者也可複製，剪貼簿拒絕時顯示提示。原始 Markdown 與逐字稿不會因顯示或複製而改寫。

會議頁使用 `processingAction()` 決定唯一處理入口：未轉錄檔案顯示「轉錄並產生摘要」，沒有摘要時顯示「產生摘要」，過期時顯示「更新摘要」，完成後則保留一般樣式的「重新產生摘要」。已有轉錄結果才提供全部重跑。複製入口依分頁放在內容工具列，各 section 的複製入口位於逐字稿分隔標題，沿用原有匯出格式。

700px 以下的側欄預設收合，展開後覆蓋於主內容之上；選擇頁面或按 Escape 會收起，並處理鍵盤焦點。手機操作不覆寫桌面的收合偏好，跨越斷點時會套用對應狀態。

每個 section 的時間由 00:00 起算，講者編號分開配置。頁面共用一個播放器，各部分的播放按鈕負責切換並開始播放，播放器上方顯示目前音檔的部分編號與名稱；下載仍依 section 分開。摘要引用會切到對應檔案的時間，保留原本的時間跳轉行為。調整 section 順序會同步重排逐字稿與既有引用，並提示重新產生摘要。檔名與檔案路徑由伺服器管理，排序 API 只能送既有 section 的 id 與標題。

介面路由（hash）：`#` 會議紀錄資料庫、`#new` 新會議、`#search=<查詢>` 搜尋、`#actions` 待辦事項、`#people` 成員與團隊、`#trash` 垃圾桶、`#me` 個人設定、`#admin` 管理後台、`#share/<token>` 開啟分享連結、`#<id>` 會議頁；`#<id>:seg-<n>` 會開啟逐字稿並跳到第 n 段，`#<id>:notes` 開啟我的筆記分頁。

讀取會議時（`view()`、`loadAll()`）會用名錄即時補上 `people`、`teams`，以及 `actions[].team/leader`。這些欄位不寫回 `meeting.json`，所以改了名錄，所有舊會議都會跟著更新。

## 私人會議檢討

`review-prompts.js` 提供有公開來源的內建提示詞。前端在「會議檢討」載入內建與登入者自訂的提示詞，使用者可修改問題、另存個人版本並接續追問。沒有媒體的草稿也可用已儲存的筆記提問。回答沿用安全 Markdown 顯示與逐字稿引用跳轉，不變更原本的摘要、筆記或正式待辦。

提問由獨立的 review 路由呼叫既有 `llm()`。模型與 effort 沿用會議的 Agent 選擇，輸入包含目前筆記、摘要、待辦、關鍵字、排序後的逐字稿及本人先前對話。團隊知識只作背景，模型必須區分會議事實、推測與建議。context window 仍由既有檢查處理，不默默裁切會議。

對話與自訂提示詞存在 `DATA_DIR/reviews.json`，按登入者 id 隔離。讀取、提問及清除均需會議 view 權限，包含 comment 與 readonly 帳號；管理員的 owner 權限不會讓他讀取其他帳號的檢討。模型呼叫在儲存鎖外進行，同人同場的併發提問回 409，完成後重新確認權限，再以 `jsonStore.mutate()` 追加對話。會議只追加不含私人內容的用量紀錄，錯誤文字亦經過處理，避免上游回顯問題造成外洩。清除只影響本人在該場會議的對話。

每則回答保留生成時的會議內容雜湊。會議內容在模型處理中改變時拒絕保存並提示重新提問；已保存回答若與目前內容版本不同，介面顯示過期提示，引用維持文字而不跳轉，避免 section 重新排序後指向錯誤發言。用量與儲存時間不影響內容版本。

「從逐字稿產生需求草稿」適用於已完成轉錄的音訊或影片。`POST /review` 的 `draft-requirements` 操作依目前帶行號的逐字稿產生 `requirements`，每筆保存伺服器產生的 ID、標題、描述、引用行號和專案建議。沒有可靠專案建議時，介面顯示「未知」，使用者可自行輸入名稱。

`confirm-requirement-plan` 依登入者、會議、草稿 ID、`contextHash` 與逐字稿雜湊查核來源。使用者確認非空白的專案名稱後，服務送出目前逐字稿及這一筆草稿，以 `requirementPlan` 保存專案確認、實作步驟、驗收條件、引用與待驗證假設。兩個操作共用私人檢討的模型、權限、傳輸政策與用量紀錄。團隊知識依目的地過濾，私人自由問答不送入這兩項操作。專案名稱只作為私有標籤。成功的確認與規劃一起保存，同一筆草稿可產生一份規劃。

同時設定 `VIDEO_REQUIREMENTS=1` 與 `FACTORY_TRIAL=1` 後，個人工作區擁有者可預覽並明確確認採納本人已確認的規劃。伺服器依會議與私人規劃回合讀取來源，重查會議存取權、會議脈絡雜湊、逐字稿雜湊及引用行號。確認綁定預覽雜湊。相同擁有者、會議與需求重送時，回傳同一筆工作項目 ID。

採納只複製標題、描述、已確認專案、實作步驟、驗收條件、確認時間及引用識別與版本。逐字稿原文、筆記、團隊知識、專案建議及待驗證假設留在原處。草稿存於 `factory-trial.json` 的 `personal.adoptedItems`，只有原採納者仍是該工作區擁有者時可讀或操作。清除檢討或會議後，已採納草稿保留採納時的快照，來源連結仍依會議權限開啟。採納本身只儲存快照。後續的 CI 嘗試與人工紀錄保存在同一私人項目。工作區的共用清單、稽核及學習提案不包含它們。

設定 `FACTORY_CI_READ_TOKEN` 後，個人工作區擁有者可在私人項目建立 CI 嘗試，人工核准採納的規劃，再以候選 SHA 和 run ID 讀回核准的個人測試庫結果。GitHub 以 `candidate.json` 的 `factoryAttemptId` 綁定嘗試。測試庫只使用合成候選，應用程式只讀取 CI 證據。失敗回執保留，修正後讀回更新的候選。固定的 Script 與 Eval 通過後，擁有者仍須對照採納的驗收條件，留下人工驗收紀錄才會標記為已驗收。

前端將提示詞設定、完整問題與回答回合分別收合。問題與回答使用安全 Markdown 顯示，圖片只顯示使用者附加並已驗證格式的 Base64 資料。預設展開最新回合，使用者的展開選擇只留在目前帳號的前端狀態，不寫進會議或私人對話檔。頁籤以明顯選取樣式及方向鍵、Home／End 切換。

會議底部待辦沿用 `actions` 陣列，分類使用既有 `owner`／`done`，不新增分類欄位。拖曳或上下移動會經既有 PATCH 儲存整個陣列的順序作為優先序，仍需 edit；view／readonly 可分類檢視，不能調整順序。儲存失敗保留原順序，儲存中鎖定重排與勾選，回應不覆蓋已切換到的會議。更新摘要時，`parseActions()` 依事項文字與負責人對應，保留既有順序及完成狀態，引用採用新摘要；新增事項依摘要順序附加，已移除的事項不保留。

### 影片需求試作開關與知識來源

`VIDEO_REQUIREMENTS=1` 開啟私人檢討的需求草稿、專案確認和規劃。未設定時，UI 隱藏入口，API 拒絕這些操作。先前的私人紀錄仍可讀取。採納另需 `FACTORY_TRIAL=1` 和獨立的 `DATA_DIR`。可用下列方式啟動隔離的來源版試作：

```sh
PORT=3933 DATA_DIR="$(mktemp -d)" VIDEO_REQUIREMENTS=1 FACTORY_TRIAL=1 mise exec -- npm run start:magpie
```

影片需求開啟後，同時是系統管理員及該會議的擁有者可在私人檢討使用已設定的知識來源：

- `TCP_INFRA_INDEX_PATH` 指向 `tcp-infra-intelligence` 已產出的 SQLite 快照，使用絕對路徑和僅擁有者可讀的檔案與目錄。查詢不刷新索引，並附上 repo、ref、SHA、檔案定位及快照狀態。未找到可用快照或存在 SQLite sidecar 時顯示不可用。
- `TCP_WIKI_COGNEE_API_KEY` 由啟動環境提供可讀取 `tcp-onboard-wiki-v2` 的 Cognee 憑證。查詢只把手動輸入的關鍵字送到 `https://cognee.curl.rs` 的 graph recall。若實例已有資料傳輸政策，`cognee` 需允許該 origin。回應保留可用的來源識別，缺少連結時會標示。

查詢結果只顯示在目前頁面，不保存到私人紀錄，也不自動寫入 Plan、模型提示或 CI。`POST /api/meetings/:id/review-knowledge` 只接受 `{source, term}`，回傳 `{status, items, message?}`。

## 會議圖片

摘要與筆記可選檔、貼上剪貼簿圖片或貼上 Base64（含 data URL）。兩個頁籤各可保存四張 PNG、JPEG 或 WebP，每張上限 700 KB。圖片與辨識結果跟隨會議分享，新增、移除及辨識均需 edit 權限。重新產生摘要會保留附件。介面在插入圖片後自動辨識，失敗時保留圖片並可手動重試。`llm()` 依目前會議模型的供應商送出對應的圖片內容區塊，辨識結果存回原附件。

會議檢討每次可附一張圖片，圖片只隨該次提問送出，並保存在本人問答回合的 `image` 欄位。沒有文字問題時可直接辨識。其他使用者無法從共享會議或私人問答 API 讀取該附件。私人對話的圖片 Base64 合計上限為 4,000,000 字元。

## 會議圖

摘要與私人檢討回合各有「產生會議圖」，需要會議 view 權限。摘要出圖使用目前摘要，檢討出圖使用登入者目前選定回合的問題與回答。兩者都帶入會議標題，檢討回合中的提示詞與原始附件不送出。

`server.js` 的 `MEETING_DIAGRAM_PROMPT` 是兩個入口共用的內建提示詞。依來源選擇流程圖、時間軸或主題分組，最多六個重點，保留原文的術語、數字和已確認的決議。使用者只需選擇出圖來源，介面不提供提示詞輸入。

伺服器在 Magpie 模式下呼叫本機 `POST /v1/images/generations`，使用 `codex/gpt-image-2.6-flare` 回傳 PNG。公司 LiteLLM 模式不會轉送會議內容給 Magpie。出圖成功就儲存，下載 PNG 可另外操作。摘要出圖需 edit 才會寫入 `meeting.json` 的 `summaryDiagram`，檢視者可照常預覽、下載。每場會議保留一張摘要圖，只有標題和摘要版本相符時才顯示。私人圖儲存在 `reviews.json` 的原問答回合，每回合保留一張，每人每場會議的私人生成圖合計最多 24,000,000 個 Base64 字元，超出時優先保留較新的圖。

重新開啟頁面可預覽圖片，點圖開啟同一個放大與下載對話框。「複製含圖 Markdown」會加入 Base64 圖片語法，原始摘要、問答與模型輸入保留原文。

## 學習迴圈（D-020）

設計與階段在 [plans/2026-10-21-learning-loop.md](plans/2026-10-21-learning-loop.md)；0.4.0 實作了 P1～P3。

```text
data/learned.json（jsonStore，修改排隊執行）
  terms[]  {term, source: "meeting:<id>"|"manual", addedBy, addedAt, enabled}
  rules[]  P4 才使用
  voices[] P5 才使用
  bench    {cases[{meetingId, frozenAt, frozenBy}], runs[], running?, lastError?}

transcribeClean(m)：processMeeting 與 benchmark 共用
  transcribe：依會議術語、參與者、knowledge.json 中獲 ASR 外送核准的共用術語排序，套用外送篩選並去重後取前 200 個
  → OpenCC → correctTerms（會議術語、允許送校對模型的 knowledge.json 術語與別名）→ flagForeignScript（中文會議裡的韓文、假名後加【?】）
    （校對合併清單仍以 500 個為上限；超過轉錄上限時不刪資料，記錄略過數量與警告）
summarizing：summarize() 與 suggestSpeakers() 同時執行；建議失敗不影響會議
```

- **團隊術語**：建立會議或修改 `glossary` 時，`learnTerms()` 把新詞加進 `terms`（不分大小寫去重）。啟用只影響本機團隊術語庫。跨會議外送只讀取 `knowledge.json` 中 `scope` 為 `external-provider-approved` 且 `destinations` 包含 `asr` 的條目。管理後台依來源分組，並顯示已獲 ASR 核准的共用詞數。
- **講者建議**：`suggestSpeakers()` 只處理還沒命名的講者。
  - 候選名字＝參與者＋名錄人員＋名錄裡的 Y leader。
  - Claude 以 effort low 回 JSON。`cleanHints()` 只保留候選名單裡的名字、一位講者一個建議、行號在範圍內的結果。
  - 結果存進 `meeting.speakerHints`，介面按「套用」才會改名。
- **Benchmark**：
  - 擁有者凍結時，在會議資料夾寫 `reference.json`（講者名字與去掉【?】的文字），並在會議記 `benchmarkAt`。
  - 管理員執行時，`runBench()` 對每個案例跑 `transcribeClean()`，再用 `benchMetrics()` 算指標，結果寫進 `bench.runs`（保留最近 50 次）。整體的講者正確率與 CER 依各場參考語音的時長加權（0.6.1 起）。每次執行附上 `fingerprint`：轉錄模型、校對模型與 effort、路徑（`llmRoute`）、端點主機的雜湊、校對提示加上知識檔別名的雜湊、團隊術語的雜湊；每一場另記會議術語的雜湊。只存雜湊，不存 key 或完整網址。會議本身不會被改動。
  - 指標：
    - 講者正確率（`speakerAccuracy()`，0.6.0、0.6.1 修正）：
      - 時間軸在每個片段與視窗的邊界切成互不重疊的時間片，所以重疊或重複的輸出片段只算一次。
      - 每個時間片裡，每位正在說話的參考講者都計入時長：有任何和他配對的輸出標籤正在作用就算正確；完全沒有輸出時算漏掉（`missed`）。
      - 輸出標籤與參考名字用匈牙利演算法（`bestAssignment()`）一對一配對，取總共同時間最大的組合。
      - 正確率不會超過 100%。每 15 分鐘一個視窗；也回傳參考語音時長（`refSeconds`）。
    - CER：去空白標點、簡繁統一後計算。
    - 術語命中、【?】數量。

## meeting.json

| 欄位 | 說明 |
|---|---|
| `id`, `title`, `createdAt` | 識別與顯示 |
| `originalName`, `file`, `mime` | 舊版單檔欄位，保留舊上傳 API 相容性；舊檔讀取時視為 `legacy` section |
| `sections[]` | 依使用者順序排列的 `{id, title, originalName, file, mime, transcribed}`；標題可改，檔案欄位不接受 PATCH |
| `sectionSpeakerMap` | 伺服器內部保存各 section 原始講者到會議講者編號的對照，重新轉錄時重用；不由 API 回傳或接受使用者修改 |
| `lang` | 使用者選的語言：`zh-TW`（預設）、`auto`、`zh-CN`、`en`、`ja`… 送給 MAI 時取 `-` 前面的部分 |
| `glossary` | 術語清單原文；`parseTerms()` 以逗號、頓號、分號、換行切分並去重 |
| `status`, `error` | 處理狀態與錯誤訊息 |
| `language` | MAI 偵測到的語言 |
| `segments[]` | `{start, end, speaker, text, raw, sectionId}`；時間相對各 section；`text` 是轉換與校對後版本，`raw` 是 MAI 原始輸出 |
| `scope`, `excluded[]` | 由 edit 權限單獨 PATCH `scope: {speakers: [0], ranges: [{id, start: 20, end: null, breaks: [{start: 600, end: 900}]}]}`。時間為各檔秒數，`end: null` 代表到結尾。排除指定講者與跨界發言，`segments` 只保留範圍內的發言，有休息時以 `part` 分段。`excluded` 僅存本機，兩個陣列傳空即可恢復完整逐字稿。原音及處理歷程保留，變更後須重新產生摘要。 |
| `speakers` | `{ "0": "Amy" }`，講者改名對照；由 `cleanSpeakers()` 驗證 |
| `participants` | 手動加入的參與者（可能沒發言）；參與者＝逐字稿講者＋這份名單 |
| `summaryStale` | 已有摘要時改了筆記、講者、參與者或 section，標為 `true` 並提示重新產生；產生期間又改筆記時保留提示 |
| `speakerHints` | `[{speaker, name, evidence: [行號], reason}]`，講者名字建議（D-020），按「套用」才改名 |
| `benchmarkAt` | 凍結為 benchmark 的時間；參考答案在同一資料夾的 `reference.json` |
| `notes` | 使用者手寫 Markdown 筆記，可在沒有媒體的草稿中儲存；摘要時一起參考 |
| `summary`, `template`, `instructions`, `outputLang` | 摘要內容與產生設定。省略 `instructions` 時沿用上次送出的自訂指示，傳空字串可清除。`[n]` 對應逐字稿，`[筆記 n]` 對應筆記原始行號，`[圖片 n]` 對應筆記第 n 張附件的辨識文字。摘要和重點可引用補充資料，決策與待辦仍須有逐字稿依據。 |
| `images[]` | 共享 Base64 圖片 `{id, field: summary｜notes, mime, data, description?}`。辨識完成後，摘要只讀取筆記附件的 `description`，不傳圖片本體。摘要 run 的 `sources` 保存筆記行、圖片 ID 與辨識文字，來源變更會標記摘要過期。 |
| `scheduledAt`, `location`, `brief`, `tags` | 使用者設定的會議時間（`YYYY-MM-DDTHH:mm`，本機時間）、地點、一句話摘要、標籤；由 `cleanMeta()` 驗證，格式不對就存成空值 |
| `ownerId`, `access`, `grants[]` | 擁有者、其他登入者的權限（private／view／comment／edit）、分享連結授權 `{userId, perm, token}` |
| `comments[]` | `{id, userId, name, text, seg, createdAt}` |
| `deletedAt`, `deletedBy` | 移到垃圾桶的時間與操作者（D-030）；有值時會議不出現在列表、搜尋、待辦，所有路由回 404，只有擁有者能還原或永久刪除 |
| `usage[]` | 每次 AI 呼叫的用量。`kind` 包含 `transcribe`、`correct`、`summary`、`review`、`image` 等。欄位包含 `provider`、`model`、`label`、`effort`、token 數、`costUsd`、`ms`、`at` 和選填的 `error`。術語校對另記被還原的行數 `rejected`（D-025） |
| `agentId`, `summaryBy` | 會議的 Agent；產生摘要的 Agent、模型、effort、時間 |
| `actions[]` | `{text, owner, done, cite}`，陣列順序為優先序。摘要完成時由 `parseActions()` 解析 `- [ ] 事項 — 負責人 [n]`；重跑時以文字與負責人對應，保留順序及完成狀態，更新引用，新增事項附加於後。相同事項重複時先對應未變的引用，否則依出現順序逐筆對應。沒有負責人欄位的舊資料僅沿用原本按文字繼承完成狀態的相容行為。舊會議沒有 actions 時，讀取時才從摘要推導 |

`PATCH /api/meetings/:id` 的 `segSpeakers: { 段落索引: 講者編號 }` 用 `reassignSpeakers()` 改段落的講者（新講者用下一個編號，另外送 `speakers` 命名）。摘要提示會列出全部參與者，並說明講者標籤已由使用者校正，待辦負責人只用這些名字。

寫入一律走 `update(id, patch)`：同一場會議的寫入排隊執行，每次都重新讀檔、合併、存檔後才輪到下一個，背景處理和使用者編輯不會互相覆蓋。需要依現有內容計算的改動（留言、用量、分享授權、段落講者）傳函式 `update(id, cur => ({...}))`，在佇列裡讀到最新內容；不要先 `load()` 再把結果傳給 `update()`。存檔先寫每次不同名稱的 `.tmp` 再 rename。

## API

| 方法與路徑 | 用途 |
|---|---|
| `GET /` | 介面 |
| `GET /markdown-runtime.js` | 本機 Markdown 解析與過濾程式，公開靜態資產，不含會議或帳號資料 |
| `GET /api/meetings` | 會議清單，依會議時間新到舊；含 `template`、`actions`、`attendees`、`people`、`teams` 與使用者屬性 |
| `POST /api/auth/register`、`/login`、`/logout`，`GET /api/auth/me` | 帳號與 session（cookie `sid`）；`/me` 也回傳 `app: {version, repo}`（取自 `package.json`），側欄用來顯示版本並查 GitHub 最新 Release |
| `PUT /api/me/profile`、`/api/me/password` | 個人資料（團隊、Y leader、成員、群組）與密碼 |
| `GET /api/admin`（含 `usage`：total、byKind、byModel、byDay）；`PUT /api/admin/settings`、`/api/admin/users/:id`；`POST /api/admin/users/:id/reset-password` | 管理後台（admin） |
| `GET /api/ai`；`PUT /api/admin/ai`；`POST /api/admin/ai/models/:id/test` | 模型與 Agent 設定（非 admin 只看到啟用的 Agent 名稱） |
| `GET`／`PUT /api/review-prompts` | 讀取內建提示詞與本人 custom 清單；PUT `{custom:[{id,title,prompt}]}` 只修改本人版本，內建提示詞不變 |
| `GET`／`POST`／`DELETE /api/meetings/:id/review` | 私人 Q&A。GET 回本人 messages，POST `{question, image?}` 依會議與本人對話回答，`image` 接收 Base64 或 data URL。DELETE 清除本人對話。均需 view，併發提問回 409 |
| `POST /api/meetings/:id/review`（需求） | `{operation: 'draft-requirements', contextHash}` 產生需求草稿。`{operation: 'confirm-requirement-plan', contextHash, requirementId, project}` 確認專案並產生單筆規劃與驗收條件。需 view。`contextHash` 取自本人 review GET 或 POST 回應。來源過期回 409，找不到本人草稿回 404，模型輸出不符格式或引用無效回 502 |
| `POST /api/meetings/:id/review-adoption` | Factory Trial 個人工作區擁有者且可檢視會議。`{planId}` 預覽本人已確認的規劃。`{planId, previewHash, confirm: true}` 重新核對來源並儲存私人草稿，回 `{itemId}`。來源或預覽過期回 409。 |
| `POST /api/meetings/:id/images`、`POST`／`DELETE /api/meetings/:id/images?id=<imageId>` | 插入 `{field, image}`、辨識指定圖片或移除。均需 edit。辨識使用會議的模型，結果跟隨圖片保存 |
| `POST /api/meetings/:id/diagram` | `{}` 以摘要出圖，`{turnId}` 以本人指定的私人檢討出圖。需 view，成功回傳 `image/png`，`X-Diagram-Saved: 1` 表示已儲存。摘要圖需 edit 才能儲存，同帳號同時產生另一張回 409 |
| `POST`／`GET /api/meetings/:id/shares`；`POST`／`DELETE /api/shares/:token` | 建立、列出、開啟、撤銷分享連結 |
| `POST`／`DELETE /api/meetings/:id/comments` | 留言（需 comment 權限；刪除限本人或擁有者） |
| `GET /api/search?q=` | 搜尋，回傳 `{terms, results[]}`；語法與計分見 D-011 |
| `GET` / `PUT /api/directory` | 讀取或以 `{csv}` 覆寫名錄，回傳 `{people, csv}`；存在 `data/directory.json` |
| `POST /api/meetings?filename&lang&title&glossary&scheduledAt&location&brief&tags` | 上傳並開始處理 |
| `POST /api/meetings`，JSON body | 建立無媒體的 `draft`，可指定筆記與會議屬性，不呼叫 AI |
| `POST /api/meetings/:id/sections?filename&title` | 加入一個音訊或影片 section，需 edit；依請求加入順序附加，不啟動轉錄 |
| `GET /api/meetings/:id` | 會議資料 |
| `DELETE /api/meetings/:id` | 需 owner（擁有者或管理員）；處理中回 409。一般會議移到垃圾桶；已在垃圾桶的會議永久刪除（資料夾、分享連結、benchmark 案例、所有人的私人檢討）。`?ifEmpty=1` 只在會議是未動過的新草稿時直接刪除，否則回 `{kept: true}`，也不會清除垃圾桶裡的會議（D-030） |
| `POST /api/meetings/:id/restore` | 擁有者把垃圾桶裡的會議還原 |
| `GET /api/meetings/trash` | 列出本人能管理（owner）的已刪除會議與 `purgeAt`；呼叫時與伺服器啟動時，清除超過 30 天的會議 |
| `PATCH /api/meetings/:id` | 接受 `title`、`speakers`、`notes`、`glossary`、`actions`、`scheduledAt`、`location`、`brief`、`tags`、`participants`、`agentId`、`lang`、`segSpeakers`，`access` 限 owner。`sections: [{id,title},…]` 必須是全部既有 section 的完整排列，用於命名與排序。處理中拒絕 section 與語言變更 |
| `GET /api/meetings/:id/audio?section=<id>` | 播放指定 section，省略時取第一個；支援 Range 與 `?download`，沒有媒體回 404 |
| `GET /api/learned` | 管理員：整份學習資料；其他人：只有啟用的團隊術語 |
| `POST /api/learned/terms` `{term}` | 新增團隊術語（唯讀帳號不行）；`PATCH` `{term, enabled}`、`DELETE ?term=` 限管理員 |
| `PUT /api/admin/ai/keys` `{modelId, key}` | 管理員設定該模型 Endpoint 的 API key；空字串＝清除。存在 `secrets.json`（600），回應只有 `keyStatus {set, last4, setAt}` |
| `POST /api/admin/transcription-test` | 管理員執行轉錄診斷，回 `{ok, message, at, model, checks}`；檢查 key 額度、ffmpeg、1 秒靜音加團隊術語的 ZDR 轉錄請求，不讀取會議錄音；會產生少量 API 費用 |
| `POST /api/admin/ai/models/:id/list` | 讀取 OpenAI 相容端點的 `GET /models`，回傳模型 ID 清單 |
| `POST /api/learned/bench` | 管理員執行 benchmark，回 202；沒有案例回 400、執行中回 409 |
| `POST`／`DELETE /api/meetings/:id/benchmark` | 擁有者凍結或取消凍結；會議尚未完成回 409 |
| `POST /api/meetings/:id/summarize` | `{template, instructions, outputLang, retranscribe}`；依目前 section 順序轉錄待處理檔案並摘要。`retranscribe: true` 重跑所有 section；處理中回 409，沒有媒體回 400 |

## LLM 呼叫（D-021）

`llm(system, content, {model, effort, log, kind})` 依 `model.provider` 分派：
- `openai`：用 `fetch` 呼叫 `{endpoint}/chat/completions`，送 `max_completion_tokens` 與 `reasoning_effort`（xhigh、max 先對應到 high）。拒答、`content_filter`、`length` 都轉成明確的錯誤。用量由 `openaiUsage()` 換算：快取的 prompt tokens 記成 `cacheReadTokens`。
- `anthropic`：原本的 Anthropic SDK 呼叫（beta stream、server-side fallbacks）。

暫時性錯誤會自動重試 2 次，間隔 2 秒與 8 秒（`RETRY.delays`，測試會縮短），判斷由 `isTransient()` 負責：408、409、429、5xx、529，以及串流截斷、連線重設。空的回應內容也視為暫時性錯誤（0.6.1 起），不會讓會議在摘要空白時顯示完成。每次失敗都記進 `usage`（帶 `error`）。

`apiKeyFor()` 的順序：`LLM_PROVIDER=openai` 而且模型沒有自己的 Endpoint 時，一律用啟動時的 `OPENAI_API_KEY`（0.6.1 起，避免把後台存過的舊 key 送到 LiteLLM）；其他情況依序是模型指定的環境變數、後台存的 key、`OPENAI_API_KEY`。

用到的模型：
- 術語校對：`pickFor(cfg, 'correct')`。
- 講者建議：`pickFor(cfg, 'speakers')`。
- 摘要：依會議的 Agent（`pickAI`）。

`ai.json` 的 `uses` 沒設定時，校對與講者建議用預設模型。

`LLM_PROVIDER=openai`（`npm run start:litellm`，D-022）時，`viaEnv()` 會把 `provider: anthropic` 而且沒有自己 Endpoint 的模型改走 `OPENAI_BASE_URL`。LiteLLM 回應的 `x-litellm-response-cost` 記成 `usage[].costUsd`。

## 外部相依與設定

| 項目 | 設定方式 |
|---|---|
| OpenRouter（轉錄） | `OPENROUTER_API_KEY`；沒設定時讀 `~/.config/openrouter/key`；設成空字串代表停用（測試用） |
| LLM（校對、摘要、講者建議；D-021） | 每個模型各有 provider、LLM Endpoint、API key。`openai`＝OpenAI 相容 `/chat/completions`（LiteLLM、magpie、OpenAI），Endpoint 留空用 `OPENAI_BASE_URL`；`anthropic`＝Anthropic SDK，留空用 `ANTHROPIC_BASE_URL`。API key 的順序：模型指定的環境變數 → 後台輸入、存在 `secrets.json` 的 key（依 Endpoint 共用）→ `OPENAI_API_KEY`／`ANTHROPIC_API_KEY`。`npm run start:magpie` 會把兩組變數都指向 magpie |
| ffmpeg | 系統 PATH |
| 埠號、資料夾 | `PORT`（預設 3000）、`DATA_DIR`（預設 `./data`） |

## 已知限制

程式裡用 `shortcut:` 註解標出，對應的後續工作在 [plans/2026-10-20-roadmap.md](plans/2026-10-20-roadmap.md)。

- 每個媒體檔用一個 base64 請求送轉錄；單一檔案很長時，OpenRouter 可能回 413。
- 每個媒體檔的術語校對一次送該檔的完整逐字稿，輸出上限是 64k tokens；整體摘要仍受模型 context window 限制。
- 錄音停止前，資料都在瀏覽器記憶體裡，分頁當掉就會遺失。
- MediaRecorder 產生的 webm 沒有時長資訊，播放時拖曳跳段可能不準。
- Markdown 原始 HTML 顯示為文字，不執行。
- 摘要待辦依事項文字與負責人配對；兩者皆相同的重複項目沿用既有順序。
- Benchmark 目前只接受單一 section，避免把不同檔案從 00:00 起算的時間軸誤當成重疊發言；多 section 的轉錄與摘要不受影響。

## 轉錄診斷

管理後台的「測試轉錄連線」與 `mise exec -- node server.js --debug-transcription` 共用 `debugTranscription()`。CLI 通過時 exit 0，失敗時 exit 1，不啟動 HTTP 伺服器。短靜音測試只驗證請求是否被接受，不驗證辨識品質、長錄音或個別會議的術語與參與者。

正式轉錄與診斷共用 `requestTranscription()`。terminal 以 `[transcribe]` 記錄開始、完成、失敗、模型、音訊 bytes、術語數、耗時、HTTP status 與可用的 request ID，不輸出 key、音訊、術語內容或上游原始 body。失敗訊息依 HTTP status 提供排查提示，經 `meeting.error` 顯示在網頁；`usage[]` 另記 `audioBytes`、`phraseCount`、`language`、`zdr`、`httpStatus` 與可用的 `requestId`。網路中斷與回應解析失敗也記錄用量。診斷結果不寫入會議用量。

MAI／Azure 的 phraseList 實測 200 個成功、201 個回 400（D-003 補充）。共用請求僅送前 200 個，`phraseCount` 記實際送出數量；有超量時另記 `omittedPhraseCount` 與 `warning`，診斷訊息、terminal 與會議用量明細都會顯示。後續校對仍使用完整合併清單，不受轉錄 API 的 200 個限制。


## 執行檔（D-017）

`scripts/build.sh` 先產生 `.build/ui.js`，預設匯出介面字串，另以 `markdownRuntime` 匯出 Marked 與 DOMPurify 程式，再依平台執行 `bun build --compile`。`server.js` 用 `COMPILED`（`import.meta.url` 含 `/$bunfs/`）判斷是否在執行檔內：在執行檔內，介面與 Markdown 程式都取自內嵌字串，資料預設在 `~/.notion-meetings`。`smoke-binary.sh` 會比對兩份內嵌資產。`dist/` 與 `.build/` 不進 git。

## 時間

一律台灣時間（D-016）：伺服器的 `TZ`、`localDay()`、`nowIso()`，介面的 `TZ`、`day()`、`dt()`、`localInput()`。新的時間戳記帶 `+08:00`，比較與排序前先換算成 UTC。

## 權限

所有 `/api` 除了 `/api/auth/*` 都要登入。有效權限 `permOf(user, meeting)`：

- admin 永遠是 owner。
- 擁有者是 owner。
- 其他人取 `access` 與 `grants` 中最高者；private 視為 none。
- readonly 最多 view。

規則：

- 會議清單與搜尋只回傳看得到的會議。
- PATCH 需要 edit；改 `access` 需要 owner。
- 留言需要 comment；重新轉錄或摘要需要 edit。
- 私人檢討讀取、提問及清除均需 view，包含 comment 與 readonly 帳號，但資料一律限制為登入者本人。修改會議權限不會把既有私人對話分享出去。提問會使用設定的 AI 模型並產生用量與費用；共享內容的修改仍需 edit。
- 看不到的會議回 404。

介面在權限不足 edit 時停用所有編輯欄位。帶 `data-keep` 的元素維持可用，例如留言框和原始辨識切換。

## 檔案（皆在 `DATA_DIR`，不進 git）

| 檔案 | 內容 |
|---|---|
| `<YYYY-MM-DD>/<id>/meeting.json`、`recording.*` | 會議與錄音原檔；日期是上傳當天的本機日期。`dir(id)` 以 id 查找（快取在記憶體），`migrateLayout()` 在啟動時把舊的 `<id>/` 搬進日期資料夾 |
| `auth.json` | 註冊開關、使用者（scrypt 雜湊）、分享連結；權限 600 |
| `reviews.json` | 本人自訂提示詞與依會議保存的私人 Q&A，按登入帳號隔離，權限 600（D-028） |
| `directory.json` | CSV 名錄，讀取時與使用者個人資料合併（`auth.mergePeople`） |
| `<YYYY-MM-DD>/<id>/reference.json` | 凍結為 benchmark 時的參考答案（D-020） |
| `ai.json` | 模型設定、Agent 與各用途的模型（`uses`）；缺少的內建項目在讀取時補上（`ai.withBuiltins`） |
| `secrets.json` | 後台輸入的 LLM API key，依 Endpoint 存；權限 600，不經任何 API 回傳（D-021） |
| `learned.json` | 團隊術語、benchmark 案例與歷次結果（D-020）；權限 600 |
| `knowledge.json` | 手動維護的團隊術語、別名及流程筆記。依 `scope` 與 `destinations` 決定送往 ASR、摘要或 Magpie 的提示內容。未分類條目保留在本機。 |
