# OpenRouter ASR 候選比較

MAI-Transcribe 2.5 保留為正式轉錄。MAI-Transcribe 2 用於已核准的 OpenRouter Azure ZDR 音訊複核。兩者屬同一模型家族，轉錄一致仍不能證實音檔內容。

| 模型 | 日期與模型 | 能力 | OpenRouter 端點與每音訊小時牌價 |
|---|---|---|---|
| MAI-Transcribe 2.5 | 正式基準 | Azure 分講者及 phraseList | Azure ZDR，US$0.10 |
| NVIDIA Nemotron 3.5 Transcribe | 2026-10-29，30B／約 4B active 的開放權重 MoE | 40 語言、最長一小時、模型支援講者歸屬與提示式術語。官方 ASCEND Mandarin–English MER 18.74% | Morph 約 US$0.0600，列有分講者，查詢時不在 ZDR 清單。DeepInfra BF16 約 US$0.1199，列在 ZDR 清單，端點標記不支援分講者。這兩條都非 Azure |
| Cohere Transcribe 2 | 2026-12-08，約 2B，Apache 2.0 | 14 語言含普通話與英文，有自動語言偵測、逐詞時間戳與 Verbatim／Clean | Cohere，US$0.09，端點未列分講者，查詢時不在 ZDR 清單 |

牌價取當次 OpenRouter endpoint API 列出的每秒價格換算。價格較低的 Nemotron 路由和目前看到的 ZDR 路由是不同端點，不能用低價推算 ZDR 成本。NVIDIA 的模型卡資料也不能代替某個供應商對 speaker 或 prompt 欄位的實際支援。ASCEND 的 MER 和專案的台灣中文術語命中率是不同指標。

**直接比較 pending。** 本次只查公開規格與已認證的 ZDR 清單，沒有送音訊給候選供應商。可比較的條件為授權 Azure ZDR 端點，或經核准的隔離本機權重。重用同一收音、相同大小與術語輸入，分別測無提示與有提示，紀錄傳回的講者欄位、45 詞命中、字元錯誤率與音檔長度、成本和延遲。沒有講者的路由只可比較辨識，不列為應用的分講者替代品。

## 來源

- [NVIDIA 模型卡](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B)
- [OpenRouter Nemotron 端點](https://openrouter.ai/api/v1/models/nvidia/nemotron-3.5-transcribe/endpoints)
- [Azure AI Foundry 的 NVIDIA 模型型錄](https://ai.azure.com/catalog/models/nvidia--nvidia-nemotron-3.5-transcribe-30b-a4b)
- [Cohere 官方發布](https://cohere.com/blog/transcribe-2)
- [OpenRouter Cohere Transcribe 2](https://openrouter.ai/cohere/transcribe-2)
- [OpenRouter API ZDR 端點清單](https://openrouter.ai/api/v1/endpoints/zdr)，需以 API key 查詢。
