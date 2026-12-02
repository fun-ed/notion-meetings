# 階段 16　完整 Chrome 的 zh-TW 語言包

**語言包落盤 `PASS`，瀏覽器宣告可用 `FAIL`。** 使用完整 Google Chrome 158.0.8127.108 的 headless 模式和獨立暫存 profile。在沒有會議程式、憑證或音訊的本機頁面，透過按鈕呼叫 `SpeechRecognition.install({ langs: ['zh-TW'], processLocally: true })`。只在此階段開放 Chrome 背景元件下載，頁面請求限本機來源。

| 證據 | 結果 |
|---|---|
| 原生 API | 新 profile 起初顯示 `downloadable`，重新啟動安裝後觀察到 `downloading`。安裝 Promise 回傳 `true`，最終 availability 仍是 `downloadable`。 |
| 檔案與 Chrome 狀態 | 元件 manifest 為 `Chrome SODA zh-TW` 版本 `1.3071.0`，目錄語系為 `cmn-Hant-TW`。SODA 引擎版本為 `1.2.13`。Chrome 的 Local State 也列出該語系及模型設定路徑。 |
| 重開後的離線查詢 | 同一 profile 回報 `zh-TW`、`zh-Hant-TW`、`zh-Hant`、`zh` 和 `cmn-Hant-TW` 均為 `downloadable`。預設品質等同 `command`，另試 `dictation`／`conversation` 都是 `unavailable`。同條件 `en-US` 預設／`command` 為 `available`。 |

安裝回傳與落盤檔案都不能代替 `available` 或實際辨識結果。第一次測試腳本讀取 HTML `output` 的方式不符 Playwright API，改讀該元素的 DOM `value` 後完整取得安裝結果。測試用專用 profile，與既有瀏覽器工作階段隔離。產品原始碼未變更。

[上一輪字幕重驗](plan-15-caption-browser-retest.md)
