# 階段 17　完整 Chrome 原生 zh-TW 辨識

**原生中文字辨識 `FAIL`，錄音保存 `PASS`。** 使用完整 Chrome 158.0.8127.108、階段 16 的專用 profile 及包含「今天天氣很好。我們明天開會。請確認測試資料。」的本機合成 WAV。Chrome 使用該檔作為測試麥克風輸入，會議頁的 `SpeechRecognition` 使用瀏覽器原生實作。測試只訂閱原生事件並委派原本的 `start()`，沒有注入辨識結果。

| 測試 | 已觀察結果 |
|---|---|
| 完整 Chrome headless 與有視窗模式 | 重開後原生 availability 仍是 `downloadable`。從會議頁開啟字幕並開始錄音，畫面顯示「本機辨識中」。兩種模式均記錄原生 `start()` 呼叫的 `processLocally: true` 與 `lang: zh-TW`，隨後收到 `error:language-not-supported`，未產生最終字幕。 |
| 獨立原生 API 對照 | 脫離會議程式直接以本機模式啟動，`zh-TW` 和 `cmn-Hant-TW` 都回報 `language-not-supported`。已可用的 `en-US` 收到 `start` 事件，但對照觀察窗內未收到最終文字，因此對照只驗證啟動。 |
| 錄音與資料保存 | 停止錄音後應用收到一段本機媒體，筆記保留，存檔的逐字稿仍空白，也未觸發正式轉錄。下載音訊經 `ffprobe` 確認為 Opus，FFmpeg 確認並非靜音。 |
| 出口條件 | 沙箱拒絕外部 TCP、主機模型代理及直接 UDP/53。頁面層攔截 GitHub 更新查詢，兩個會議頁流程均無未捕捉的頁面錯誤。 |

目前 UI 在呼叫原生 `start()` 前就顯示「本機辨識中」，且沒有處理此次收到的辨識錯誤事件，因此即使瀏覽器拒絕辨識，畫面仍顯示辨識中。將該提示與實際原生狀態同步是後續 UI 項目，語言包已落盤卻仍被拒絕的 Chrome 內部原因則未確定。本階段只交付驗證結果。[字幕啟動與事件處理](../../public/index.html#L1374)

[語言包安裝與離線查詢](plan-16-chrome-zh-tw-pack.md) · [上一輪字幕顯示重驗](plan-15-caption-browser-retest.md)
