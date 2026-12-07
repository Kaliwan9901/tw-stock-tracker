#!/usr/bin/env python3
"""抓取台股日成交資料，累積存到 data/stocks.json。

- 上市（TWSE）：證交所「個股日成交資訊」按月查詢
- 上櫃（TPEX）：櫃買中心「個股日成交資訊」按月查詢
- 第一次遇到某檔股票時補抓近 6 個月，之後每次抓當月（月初時連上月一起抓）
- 依日期合併，同一天只留一筆；某檔失敗時保留舊資料並記錄錯誤
- 只有資料真的有變動才會寫檔（讓 workflow 判斷要不要 commit）

只用 Python 標準函式庫，不需要 pip install。
"""
from __future__ import annotations

import json
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WATCHLIST = ROOT / "watchlist.json"
DATA_FILE = ROOT / "data" / "stocks.json"

TW_TZ = timezone(timedelta(hours=8))
BACKFILL_MONTHS = 6          # 第一次補抓幾個月
REQUEST_INTERVAL = 3.5       # 每次請求間隔秒數（證交所大約每 5 秒 3 次就會擋）
RETRIES = 3
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

_last_request = 0.0


def log(msg: str) -> None:
    print(msg, flush=True)


def http_get_json(url: str) -> dict:
    """GET 並解析 JSON；自動控制請求間隔、失敗重試。"""
    global _last_request
    last_err: Exception | None = None
    for attempt in range(1, RETRIES + 1):
        wait = REQUEST_INTERVAL - (time.time() - _last_request)
        if wait > 0:
            time.sleep(wait)
        _last_request = time.time()
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA,
                "Accept": "application/json, text/plain, */*",
            })
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw)
        except Exception as e:  # noqa: BLE001
            last_err = e
            log(f"    第 {attempt} 次請求失敗：{e}")
            time.sleep(REQUEST_INTERVAL * attempt * 2)
    raise RuntimeError(f"請求失敗：{url}（{last_err}）")


# ---------- 解析工具 ----------

def to_num(s) -> float | None:
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return float(s)
    t = re.sub(r"[^\d.\-]", "", str(s).replace(",", ""))
    if t in ("", "-", ".", "--"):
        return None
    try:
        return float(t)
    except ValueError:
        return None


def roc_to_iso(s: str) -> str | None:
    """'115/12/01' → '2026-12-01'"""
    m = re.search(r"(\d{2,3})\D+(\d{1,2})\D+(\d{1,2})", str(s))
    if not m:
        return None
    y, mo, d = int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3))
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return None


def find_col(fields: list[str], keywords: list[str], default: int) -> int:
    clean = [re.sub(r"\s", "", f or "") for f in fields]
    for kw in keywords:
        for i, f in enumerate(clean):
            if kw in f:
                return i
    return default


def parse_rows(fields: list[str], rows: list[list], volume_multiplier: float) -> list[dict]:
    """把表格轉成 [{date, open, high, low, close, volume}]，volume 單位為「股」。"""
    i_date = find_col(fields, ["日期"], 0)
    i_vol = find_col(fields, ["成交股數", "成交仟股", "成交張數"], 1)
    i_open = find_col(fields, ["開盤"], 3)
    i_high = find_col(fields, ["最高"], 4)
    i_low = find_col(fields, ["最低"], 5)
    i_close = find_col(fields, ["收盤"], 6)
    out = []
    for r in rows:
        try:
            d = roc_to_iso(r[i_date])
            close = to_num(r[i_close])
        except IndexError:
            continue
        if not d or close is None:  # 沒有成交的日子跳過
            continue
        vol = to_num(r[i_vol]) if len(r) > i_vol else None
        out.append({
            "date": d,
            "open": to_num(r[i_open]),
            "high": to_num(r[i_high]),
            "low": to_num(r[i_low]),
            "close": close,
            "volume": int(round(vol * volume_multiplier)) if vol is not None else None,
        })
    return out


# ---------- 資料來源 ----------

def fetch_twse_month(code: str, y: int, m: int) -> tuple[list[dict], str | None]:
    """證交所：個股日成交資訊（成交股數單位為股）。"""
    q = urllib.parse.urlencode({"date": f"{y}{m:02d}01", "stockNo": code, "response": "json"})
    j = http_get_json(f"https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?{q}")
    stat = str(j.get("stat", ""))
    if stat.upper() != "OK":
        # 「很抱歉，沒有符合條件的資料!」＝該月沒交易（例如還沒上市），不算錯
        if "沒有符合" in stat or "查詢日期" in stat:
            return [], None
        raise RuntimeError(f"證交所回應：{stat}")
    name = None
    m_title = re.search(r"\s" + re.escape(code) + r"\s+(\S+)", j.get("title", ""))
    if m_title:
        name = m_title.group(1)
    return parse_rows(j.get("fields", []), j.get("data", []), 1), name


def fetch_tpex_month(code: str, y: int, m: int) -> tuple[list[dict], str | None]:
    """櫃買中心：個股日成交資訊（成交量單位為千股），新版網址失敗時改用舊版。"""
    try:
        q = urllib.parse.urlencode({"code": code, "date": f"{y}/{m:02d}/01", "response": "json"})
        j = http_get_json(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?{q}")
        tables = j.get("tables") or []
        if tables:
            t = tables[0]
            name = j.get("name") or None
            if not name:
                mt = re.search(re.escape(code) + r"\s*(\S+)", str(t.get("title", "")) + " " + str(t.get("subtitle", "")))
                name = mt.group(1) if mt else None
            return parse_rows(t.get("fields", []), t.get("data", []), 1000), name
        if str(j.get("stat", "")).lower() == "ok":
            return [], None
        raise RuntimeError(f"櫃買中心回應：{j.get('stat')}")
    except Exception as e:  # noqa: BLE001
        log(f"    新版櫃買 API 失敗（{e}），改用舊版")
    q = urllib.parse.urlencode({"l": "zh-tw", "d": f"{y - 1911}/{m:02d}", "stkno": code})
    j = http_get_json(f"https://www.tpex.org.tw/web/stock/aftertrading/daily_trading_info/st43_result.php?{q}")
    fields = ["日期", "成交仟股", "成交仟元", "開盤", "最高", "最低", "收盤", "漲跌", "筆數"]
    return parse_rows(fields, j.get("aaData", []), 1000), (j.get("stkName") or None)


# ---------- 主流程 ----------

def months_back(today: date, n: int) -> list[tuple[int, int]]:
    """回傳從 n 個月前到本月的 (年, 月)，由舊到新。"""
    out = []
    y, m = today.year, today.month
    for _ in range(n + 1):
        out.append((y, m))
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return list(reversed(out))


def main() -> int:
    cfg = json.loads(WATCHLIST.read_text(encoding="utf-8"))
    old = {}
    if DATA_FILE.exists():
        try:
            old = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            log("警告：舊的 stocks.json 無法解析，將重新建立")
    old_stocks = {s["code"]: s for s in old.get("stocks", [])}

    today = datetime.now(TW_TZ).date()
    new_stocks, errors = [], []

    for item in cfg["stocks"]:
        code, market = item["code"], item["market"].upper()
        prev = old_stocks.get(code, {})
        history = {r["date"]: r for r in prev.get("history", [])}
        name = item.get("name") or prev.get("name") or ""
        backfilled = bool(prev.get("backfilled"))

        if backfilled:
            months = months_back(today, 1 if today.day <= 7 else 0)
        else:
            months = months_back(today, BACKFILL_MONTHS)
        log(f"[{code}] {market} 抓取 {len(months)} 個月：{months[0]} ~ {months[-1]}")

        fetch = fetch_twse_month if market == "TWSE" else fetch_tpex_month
        month_errors, ok_count = [], 0
        for (y, m) in months:
            try:
                rows, got_name = fetch(code, y, m)
                ok_count += 1
                if got_name and not item.get("name"):
                    name = got_name
                for r in rows:
                    history[r["date"]] = r  # 同一天覆寫成最新值，不會重複
                log(f"    {y}-{m:02d}：{len(rows)} 筆")
            except Exception as e:  # noqa: BLE001
                month_errors.append(f"{y}-{m:02d}: {e}")
                log(f"    {y}-{m:02d} 失敗：{e}")

        if month_errors:
            errors.append({"code": code, "message": "；".join(month_errors)})
        # 補抓要全部月份都成功才算完成，否則下次再補
        if not backfilled and not month_errors:
            backfilled = True

        new_stocks.append({
            "code": code,
            "name": name or code,
            "market": market,
            "market_label": "上市" if market == "TWSE" else "上櫃",
            "backfilled": backfilled,
            "history": [history[d] for d in sorted(history)],
        })

    result = {
        "updated_at": old.get("updated_at"),
        "compare": cfg.get("compare", []),
        "stocks": new_stocks,
        "errors": errors,
    }

    def comparable(d: dict) -> str:
        return json.dumps({k: d.get(k) for k in ("compare", "stocks", "errors")},
                          ensure_ascii=False, sort_keys=True)

    if old and comparable(old) == comparable(result):
        log("資料沒有變動，不寫檔。")
    else:
        result["updated_at"] = datetime.now(TW_TZ).isoformat(timespec="seconds")
        DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
        DATA_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        log(f"已寫入 {DATA_FILE.relative_to(ROOT)}")

    for e in errors:
        log(f"::warning title=抓取失敗 {e['code']}::{e['message']}")
    # 永遠回傳 0：單檔失敗不讓整個流程失敗
    return 0


if __name__ == "__main__":
    sys.exit(main())
