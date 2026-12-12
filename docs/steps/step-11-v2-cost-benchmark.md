# Step 11 — Kết Quả Benchmark Chi Phí & Trí Nhớ v2.0 (`v2short`, `v2stress ~196.5k`, `v2cost`)

- **Thời điểm:** 2026-12-12
- **Model cố định:** `gemini-4-hydrogen-medium` | **Giới hạn song song:** `MAX_CONCURRENCY = 4`
- **Phạm vi cô lập:** `F:\agy-compact-lab\lab\runs\{v2short,v2stress,v2cost}\` (0 thay đổi tới hệ thống)
- **Công thức chi phí quy đổi:** `weightedCost = 1.0 × uncachedIn + 0.10 × cacheRead + 6.0 × output`

## Kết quả 3 đợt đo v2.0 (`baseline` vs `v2core`, 2 vòng/nhánh = 4 agent song song/đợt)

| Đợt đo | Nhánh | Fact Retention | Test Pass | Peak Tokens | Checkpoints | Rehyd Chars (tổng) | Dup Blocked | Cache Hit % | `weightedCost` | Chênh chi phí | Thời gian TB |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Batch 1: `v2short`** (~23k) | `baseline` | 100.0% | 100% | 22,767 | 0 | 0 | 0 | 64.3% | 82,960 | — | 40.2s |
| | `v2core` | 100.0% | 100% | 23,156 | 0 | 0 | 0 | **66.2% (+1.9pp)** | 84,769 | +2.2% *(giảm từ +6.2% v1)* | 46.8s |
| **Batch 2: `v2stress`** (~196.5k, 2 compact) | `baseline` | **82.5%** (`100%`, `65%`) | 100% | 196,429 | 2 | 0 | 0 | 70.1% | 552,891 | — | 125.4s |
| | **`v2core` (GO)** | **100.0% (+17.5pp)** | **100%** | **195,591** | 2 | **1,964c (-84% vs v1)** | 16 | **72.6% (+2.5pp)** | **539,368** | **-2.4% (rẻ hơn!)** | **116.2s (-9.2s)** |
| **Batch 3: `v2cost` (trước vá 46KB)** | `v2core` | 100.0% | 100% | 107,360 | 0 | 0 | 16 *(chặn nhầm)* | 80.8% | 368,669 | +3.4% | 79.9s |
| **Batch 3: `v2cost` (sau vá 46KB)** | `baseline` | 100.0% | 100% | 112,854 | 0 | 0 | 0 | 77.4% | 355,280 | — | 69.2s |
| | `v2core` | 100.0% | 100% | 112,935 | 0 | 0 | **0** | 77.3% (-0.1pp) | 357,094 | **+0.5% (hoà vốn)** | **68.6s (-0.6s)** |

## Bug thật đã bắt được & vá ngay trong Step 11
- Ở lượt chạy `v2cost` đầu tiên, các file log `48.4 KB` bị `read_file` của `agy` cắt ở `46,080` bytes (chỉ trả dòng `1..244`), nhưng `PostToolUse` lại ghi nhận nhầm `[1, 999999]` khiến `Duplicate-Read Blocker` chặn nhầm lượt đọc đuôi `L245..263` (làm tăng chi phí `+3.4%`).
- **Đã vá trong `core/engine.mjs`** (`SAFE_UNTRUNCATED_READ_BYTES = 40960`): chỉ đánh dấu đã đọc toàn file không giới hạn dòng khi `st.size <= 40,960` bytes; bổ sung regression test vào `tests/v2-cost-opt.test.mjs` (**10/10 PASS**); chạy lại `v2cost` giảm chênh lệch từ `+3.4%` xuống `+0.5%` (0 chặn nhầm, nhanh hơn Baseline `0.6s`).
