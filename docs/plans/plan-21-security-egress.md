# 階段 21　安全驗證：出站隔離

**合成試用 `PASS`，真實資料核准待辦。** 在完整 Chrome 和 Node 外層套用同一個 macOS sandbox，只允許連到暫存應用的 loopback TCP 埠。Chrome 使用新 profile，應用使用新的 `DATA_DIR` 和假憑證。頁面外部請求另由瀏覽器測試端攔截。

- Chrome NetLog 記到三次 TCP 成功，目的地都是測試應用埠。五次 UDP connect 結束事件皆為 `ERR_ACCESS_DENIED`（`-10`）。NetLog 也記到六個 Chrome 背景 URL 主機，包含更新和帳號相關網域。頁面層另攔住 GitHub 更新查詢。背景請求開始事件不能視為連線成功。
- 外層沙箱探測確認 IPv4／IPv6 外部 TCP、本機模型代理埠及 IPv4／IPv6 直接 UDP/53 都被拒絕。外部 URL Skill 在隔離下取件失敗。
- 實際介面觸發十項 AI 出口斷言。OpenRouter 正式轉錄失敗仍保留音訊，診斷在金鑰狀態失敗即停止。替身確認診斷使用獨立靜音，正式轉錄帶音訊、合成術語及 ZDR 選項。文字失敗只重試原端點，非 Magpie 模式不送出出圖請求，主機 Magpie 埠在原生嘗試時也被隔離。替身另確認私人問答和出圖的指定路由。瀏覽器無未捕捉頁面錯誤。

證據層級為測試程序、Chrome NetLog 和原生請求的回報。此次未擷取全機封包、連真實供應商或執行獨立安全複核。公司資料試用仍須資料與安全權責人核准用途、工作區、每種資料與目的地、讀者和保留政策。ZDR 只驗證請求內容，實際供應商留存另待核准和查證。

[前一次 AI 出口試用](plan-11-ai-egress.md) · [正式資料的驗收門檻](plan-02-workflow-design.md#roadmap回退與驗收)
