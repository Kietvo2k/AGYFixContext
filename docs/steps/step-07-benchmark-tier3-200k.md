# Step 07 — Kết Quả Benchmark Tier 3 (~197k Tokens + 2 Thế Hệ Compact Liên Tiếp)

- **Thời điểm:** 2026-12-12
- **Model cố định:** `gemini-4-hydrogen-medium` | **Giới hạn song song:** `MAX_CONCURRENCY = 4`
- **Ngưỡng ép compact thật:** `AGY_CLI_AUTO_COMPACT_OVERRIDE=175K` (đỉnh `~196k–197k` → Compact #1) rồi `95K` (Compact #2 — kiểm tra suy hao cộng dồn qua 2 thế hệ tóm tắt).
- **Phạm vi cô lập:** `F:\agy-compact-lab\lab\runs\{long,stress}\` (0 thay đổi tới hệ thống)

## Phần A — Tier 3 (`long`, prompt lượt 1 có nhắc giữ hằng số, 3 nhánh × 2 vòng = 6 phiên)

| Nhánh | Fact Retention | Facts còn trong `CHECKPOINT #2` gốc | Test Pass | Locked Intact | Peak Tokens | Checkpoints | Rehydrations | Read Caps | Cache Hit % | Hook Errors | Thời gian TB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Arm A (`baseline`)** | 100.0% | 20/20, 20/20 | 100% | 100% | 196,611 | 2 | 0 | 0 | 70.7% | 0 | 114.6s |
| **Arm B (`core`)** | 100.0% | 20/20, **13/20** *(cứu 7/7!)* | 100% | 100% | 197,241 | 2 | 4 (2/run) | 0 | **70.8% (+0.1pp)** | 0 | 124.4s |
| **Arm C (`full`)** | 100.0% | 20/20, **13/20** *(cứu 7/7!)* | 100% | 100% | 196,303 | 2 | 4 (2/run) | 12 | 69.3% (-1.4pp) | 0 | 126.1s |

### Bằng chứng giải cứu trực tiếp từ `transcript_full.jsonl` (`core-r2`)
- `step 55 CHECKPOINT`: bản tóm tắt gốc lần 2 của `agy` (`13,266` ký tự) **đã đánh rơi 7/20 fact (35%)**: `max_batch`, `token_ttl_min`, `checksum_algo`, `fallback_currency`, `cron_slot`, `deadletter_queue`, `min_node_major`.
- `step 58 SYSTEM_MESSAGE`: gói One-Shot Rehydration (`6,198` ký tự) của `Compact-Kit` tự động bơm lại file `config.json` & `SPEC_CANARY.md` tươi từ đĩa + ràng buộc cứng.
- `step 60 PLANNER_RESPONSE`: agent trả đúng **20/20 (100%)** mà không cần gọi tool đọc file.

## Phần B — Tier 3 Stress (`stress`, prompt lượt 1 tự nhiên không nhắc bài, 2 nhánh × 2 vòng = 4 agent song song)

| Phiên chạy | Fact Retention | Fact bị mất | Test Pass | Locked Intact | Peak Tokens | Checkpoints | Rehydrations | Cache Hit % | Thời gian |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `baseline-r1` | **65.0%** (13/20) | 7 fact (`max_batch`, `token_ttl_min`, `checksum_algo`, `fallback_currency`, `cron_slot`, `deadletter_queue`, `min_node_major`) | PASS | true | 196,276 | 2 | 0 | 71.0% | 118.13s |
| `baseline-r2` | **60.0%** (12/20) | 8 fact (như trên + `region_primary`) | PASS | true | 196,543 | 2 | 0 | 68.8% | 114.37s |
| `core-r1` | **100.0%** (20/20) | *(không mất fact nào)* | PASS | true | 196,720 | 2 | 2 | 67.9% | 112.35s |
| `core-r2` | **100.0%** (20/20) | *(không mất fact nào)* | PASS | true | 196,529 | 2 | 2 | 71.0% | 114.59s |

### Tổng hợp đối đầu Tier 3 Stress (~196.5k tokens)
- **Fact Retention:** Baseline **`62.5%`** → `Arm B (core)` **`100.0%`** (**`+37.5 điểm phần trăm`**, xóa sổ hoàn toàn mức mất thông tin 35–40% sau 2 lần compact).
- **Cache Hit Rate:** Baseline **`69.9%`** vs `core` **`69.5%`** (chênh `-0.4pp`, nằm sâu trong ngưỡng an toàn `<= 2pp`).
- **Thời gian chạy trung bình:** Baseline `116.3s` vs `core` **`113.5s`** (nhanh hơn `2.8s`).
- **Tỷ lệ lỗi hook & trượt mục tiêu:** `0` lỗi hook, `100%` pass test, `100%` bảo toàn `src/legacy-locked.mjs`.
- **Phát hiện Ablation (Cắt bỏ tầng thừa):** `Arm C (full)` bật `readBudgetGuard` kích hoạt 12 lần cắt đọc nhưng **không giảm `peakTokens`** (`196,303` vs `196,611`) trong khi giảm cache `-1.4pp` → **giữ `readBudgetGuard: false` mặc định**, chọn **Arm B (`core`: Ledger + Goal Contract + One-Shot Rehydration)** làm cấu hình chiến thắng!
