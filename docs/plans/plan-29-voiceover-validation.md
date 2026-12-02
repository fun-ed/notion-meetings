# 階段 29　實際 VoiceOver 驗證

**VoiceOver 播報 `BLOCKED`。** 在 macOS 15.7.2，以有視窗的 Chrome for Testing、獨立會議資料目錄及合成筆記嘗試實際讀屏。瀏覽器維持 loopback 沙箱，桌面控制另由沙箱外程序執行。

- VoiceOver 可啟動，但 AppleScript 讀取字幕面板狀態和最後一句播報均有 `AppleEvent timed out (-1712)`。測試曾偵測到 VoiceOver Quickstart 成為前景，替代的字幕面板路徑沒有擷取到可核對的播報。
- 瀏覽器層仍可確認搜尋結果顯示一筆，Enter 開啟筆記結果後，焦點在「我的筆記」面板。這兩項觀測來自瀏覽器，VoiceOver 對「0 場會議」、「1 場會議」及筆記面板的語音輸出仍待確認。

在可互動的 macOS 桌面續測時，用合成筆記準備可唯一命中和不會命中的查詢。啟用 VoiceOver 後，在搜尋欄依序查詢，確認焦點仍在搜尋欄時會播報筆數。再用鍵盤開啟筆記結果，確認讀到「我的筆記」及可接續讀取的合成內容。保留 VoiceOver 字幕面板或最後一句播報作為證據。

[搜尋狀態和焦點的前一輪驗證](plan-28-ui-search-accessibility-fix.md)
