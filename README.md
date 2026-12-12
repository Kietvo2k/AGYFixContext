# AGYFixContext (`agy-compact-kit` v2.0)

Hệ thống **Delta-Only Post-Compact Rehydration, Goal-Contract Anchor & Duplicate-Read Cost Guard** tuân thủ **100% Google ToS** cho cả 4 bề mặt Google Antigravity (**CLI `agy`**, **App 2.0 Hub**, **Antigravity IDE độc lập**, và **VS Code Extension `Google.google-antigravity`**).

## Tổng hợp kết quả kiểm chứng cô lập (35 phiên `gemini-4-hydrogen-medium` + 10 unit/fault tests)
- **Phán quyết cuối cùng:** **GO (`v2core`, `--tier 1`)** — vừa **giữ 100% trí nhớ sau 2 lần compact ~196.5k tokens**, vừa **xóa bỏ thuế chi phí của v1.0 và rẻ hơn Baseline `-2.4%` ở phiên dài**.
- **Tổng hợp 4 phiên ~196.5k tokens + 2 compact (prompt tự nhiên: `stress` + `v2stress`):**
  - **Fact Retention:** Baseline `72.5%` (`65%`, `60%`, `100%`, `65%`) → **`AGYFixContext` `100.0%` trên 4/4 phiên (`+27.5pp`)**
  - **Kích thước Rehydration (v2.0 vs v1.0):** giảm **`84%`** (`1,964` ký tự vs `~12,400` ký tự) nhờ **Delta-Only Rehydration**
  - **Chi phí quy đổi (`v2stress`):** `v2core` **rẻ hơn Baseline `-2.4%`** (`539,368` vs `552,891`), **cache cao hơn `+2.5pp`** (`72.6%` vs `70.1%`), **nhanh hơn `9.2s`** (`116.2s` vs `125.4s`)
  - **Phiên ngắn/trung bình:** Zero-Tax Mode giảm chênh chi phí từ `+6.2%` (v1.0) xuống mức nhiễu **`+0.5%` đến `+2.2%`**
  - **An toàn bộ nhớ & lỗi:** `state.json` cố định `~3 KB` (`O(1)`), `0` lỗi hook trên toàn bộ 35 phiên LLM + `10/10 PASS` unit/fault tests.
- **Giới hạn trung thực so với Claude Code:** Vì `agy` không mở API `cache_edits` phía server cho hook, `v2core` **không** làm phiên rẻ đi 30–50% như Claude Code — giá trị thực của v2.0 là **chống mất 35–40% chi tiết sau compact ở phiên dài mà không bị đội chi phí (thậm chí rẻ hơn nhẹ ~2.4% và nhanh hơn)**.

Xem đầy đủ bảng đối chiếu v1.0 vs v2.0 vs Baseline tại [lab/report.md](lab/report.md) và toàn bộ 12 bước tại [docs/steps/](docs/steps/).

## Lệnh vận hành nhanh
```bash
node bin/setup.mjs detect          # Quét 4 bản Antigravity (chỉ đọc)
node bin/setup.mjs check-updates   # Đối chiếu releases.json (chỉ đọc)
npm test                           # Chạy 10 unit + fault-injection tests (0 token)

# Cài ở 1 workspace (chỉ chạy khi bạn chủ động đồng ý)
node bin/setup.mjs install --scope workspace --workspace <project-dir> --tier 1
node bin/setup.mjs doctor --scope workspace --workspace <project-dir>

# Hoàn tác nguyên trạng 1 lệnh
node bin/setup.mjs rollback --scope workspace --workspace <project-dir>
```
