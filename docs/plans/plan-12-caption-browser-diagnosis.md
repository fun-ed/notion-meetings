# 階段 12　即時字幕瀏覽器診斷

**已將崩潰縮小到 Chromium headless shell 的原生語音 API 呼叫。** 隔離下，以不含會議程式、不錄音的空白測試頁呼叫 `SpeechRecognition.available({ langs: ['zh-TW'], processLocally: true })`，Chromium headless shell 153.0.8010.12 回報 `Target crashed`。原會議流程也再次在開啟字幕時發生 `Page crashed`，第一段已存錄音保留。這證明會議資料、段落數和錄音並行都不是重現所需條件。瀏覽器內部崩潰原因仍未知。

同一隔離方式下，完整 Chrome 158.0.8127.108 的 headless 模式回傳 `downloadable`，等待三秒後語言包安裝仍未完成。從實際會議介面開啟字幕再錄音，兩段均成功儲存、重開、播放及下載，無未捕捉的頁面錯誤。字幕區 DOM 有「正在下載本機語言包」，但 `hidden` 為真且 `display: none`，使用者看不到提示。實際中文字辨識仍待已備妥語言包的環境驗證。

完整 Chrome 啟動問題透過局部開放其暫存 `SingletonSocket` 解決。隔離仍只容許應用 TCP 埠。外部 TCP、主機模型代理 TCP 與直接 UDP/53 探測均被拒絕。使用獨立臨時 profile 及合成音訊，瀏覽器頁面層唯一觀察並攔截的外部主機是 GitHub 更新查詢。該觀察範圍為 page requests，瀏覽器內部語言包下載不在這份清單內。

[原錄音報告](plan-10-browser-recording.md)
