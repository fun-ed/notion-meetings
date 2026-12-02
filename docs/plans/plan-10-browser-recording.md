# 階段 10　瀏覽器合成試用：錄音

**基本錄音 `PASS`，即時字幕 `INCONCLUSIVE`。** 以 FFmpeg 產生 440 Hz 的 WAV，交由 Chromium 的假麥克風讀取。從實際會議頁按開始與停止，兩次均看到錄音計時、媒體段落建立及「待轉錄」。瀏覽器只送出兩次本機 `/sections` POST，沒有送出 `/summarize`。重新載入後兩段錄音與原筆記均保留。第二段在瀏覽器播放時進度前進，下載的 WebM 經 `ffprobe` 辨識為 Opus 音訊。

即時字幕預設關閉。另以全新資料進行兩次開啟字幕的測試，Chromium headless shell 都在第二次開始錄音時回報 `Page crashed`，來不及觀察字幕提示或辨識。已保存的第一段仍在伺服器資料目錄，狀態維持待轉錄，筆記也保留。完整 Google Chrome 在同一網路沙箱因 profile 的 Unix socket 被拒而未啟動。這些結果尚不足以判定真實瀏覽器或麥克風環境是否會重現，也未驗證語言包下載或本機字幕品質。

驗證沿用單一 loopback 應用埠和暫存 `DATA_DIR`。通過的兩段錄音中，唯一觀察到並攔截的外部頁面請求是 GitHub 版本查詢，無未捕捉的頁面錯誤。測試使用純合成音訊，未接觸實體麥克風或真實會議。

[瀏覽器隔離設定](plan-07-browser-daily-meeting.md)
