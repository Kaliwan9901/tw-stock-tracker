# 台股自選股追蹤（手機版）

- 網頁：GitHub Pages（純 HTML/CSS/JS），只讀 `data/stocks.json`
- 資料：GitHub Actions 每個交易日台灣時間 14:30 執行 `scripts/fetch_stocks.py`
  - 上市：臺灣證券交易所「個股日成交資訊」（按月查詢）
  - 上櫃：證券櫃檯買賣中心「個股日成交資訊」（按月查詢）
  - 第一次會補抓近 6 個月；之後每天合併新資料，同一天不重複；失敗時保留舊資料
  - 資料有變動才 commit

## 手動更新資料
GitHub repo → **Actions** → 左邊「更新股價並發佈網頁」→ **Run workflow** → 綠色按鈕。

## 新增 / 移除股票
編輯 `watchlist.json` 的 `stocks`，加一行：

```json
{ "code": "2317", "name": "鴻海", "market": "TWSE" }
```

`market`：上市填 `TWSE`、上櫃填 `TPEX`。`name` 可留空字串讓程式自動抓。
存檔後到 Actions 手動執行一次，新股票會自動補抓 6 個月歷史。

`compare` 是疊圖比較的兩檔代號。

> 本專案只整理公開行情資料，不提供任何投資建議。
