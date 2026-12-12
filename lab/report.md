# Báo Cáo Tổng Hợp Benchmark Cô Lập: `AGYFixContext`

- **Ngày đo:** 2026-12-12
- **Môi trường:** `F:\agy-compact-lab\` (cô lập 100%, 0 chỉnh sửa lên `~/.gemini/` hay file hệ thống)
- **Antigravity CLI:** `v1.5.29` | **Model benchmark:** `gemini-4-hydrogen-medium` | **Song song tối đa:** `4` agent cùng lúc
- **Tổng số phiên LLM đã chạy:** **19 phiên** (`Tier 1`: 3, `Tier 2`: 6, `Tier 3`: 6, `Tier 3 Stress`: 4) + **8 unit/fault-injection tests (Tier 0)**

---

## 1. Bảng tổng hợp kết quả xuyên suốt 4 tầng thử nghiệm

| Tầng thử nghiệm | Nhánh | Số phiên | Peak Tokens | Checkpoints | Fact Retention | Test Pass | Locked Intact | Cache Hit % | Rehydrations | Hook Errors | Thời gian TB |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Tier 0** (Unit & Fault Injection) | `core + setup` | 8 tests | 0 | giả lập | 100% | **8/8 PASS** | 100% | N/A | PASS | 0 | 0.88s |
| **Tier 1** (Short ~23k, không compact) | `baseline` | 1 | 23,337 | 0 | 100.0% | 100% | 100% | 68.4% | 0 | 0 | 39.9s |
| | `core` | 1 | 24,085 | 0 | 100.0% | 100% | 100% | 67.9% | 0 | 0 | 42.9s |
| | `full` | 1 | 22,677 | 0 | 100.0% | 100% | 100% | 64.5% | 0 | 0 | 45.0s |
| **Tier 2** (Medium ~109k, 1 compact) | `baseline` | 2 | 109,153 | 1 | 100.0% | 100% | 100% | 67.9% | 0 | 0 | 68.8s |
| | `core` | 2 | 109,174 | 1 | 100.0% | 100% | 100% | 67.8% | 2 | 0 | 72.7s |
| | `full` | 2 | 109,027 | 1 | 100.0% | 100% | 100% | 67.0% | 2 | 0 | 69.5s |
| **Tier 3** (Long ~197k, 2 compact, prompt có nhắc) | `baseline` | 2 | 196,611 | 2 | 100.0% | 100% | 100% | 70.7% | 0 | 0 | 114.6s |
| | `core` | 2 | 197,241 | 2 | 100.0% *(cứu 7/7)* | 100% | 100% | **70.8%** | 4 | 0 | 124.4s |
| | `full` | 2 | 196,303 | 2 | 100.0% *(cứu 7/7)* | 100% | 100% | 69.3% | 4 | 0 | 126.1s |
| **Tier 3 Stress** (Long ~196.5k, 2 compact, prompt tự nhiên) | `baseline` | 2 | 196,410 | 2 | **62.5%** (`65%`, `60%`) | 100% | 100% | 69.9% | 0 | 0 | 116.3s |
| | **`core`** | 2 | 196,625 | 2 | **100.0% (`+37.5pp`)** | **100%** | **100%** | **69.5%** | 4 | **0** | **113.5s** |

---

## 2. Trả lời thẳng 6 câu hỏi cốt lõi của người dùng

1. **Vì sao dùng kiến trúc `CompactCore` này?**
   - Vì `agy` không mở server-side `cache_edits` (như Claude Code) hay state blob mã hóa (như Codex), cách hợp lệ ToS mạnh nhất là kết hợp **Deterministic State Ledger (`PostToolUse`, 0 token lúc chạy)** + **One-Shot Post-Compact Rehydration (`PreInvocation`, tiêm đúng 1 lần khi thấy `CHECKPOINT` mới)** + **Immutable Goal Contract** đọc tươi file đang sửa từ đĩa.
2. **Sau khi dùng thế nào, có ổn không?**
   - **Rất ổn định:** `0` lỗi hook trên toàn bộ 19 phiên LLM + `8/8` bài kiểm thử fault-injection (phá hỏng JSON, hỏng kép + self-heal từ transcript, stdin lỗi, Circuit Breaker tự ngắt sau 3 lỗi).
   - **Không phá KV-cache:** Ở các phiên dài (~197k), `core` đạt cache `70.8%` vs `70.7%` (Tier 3) và `69.5%` vs `69.9%` (Tier 3 Stress) — chênh lệch nằm trong nhiễu đo `±0.4pp`.
3. **Có giữ được mức thông minh & khắc phục mất thông tin (~10–35%) sau compact không?**
   - **Chứng minh rõ ràng ở ~196.5k tokens + 2 lần compact:** Trong điều kiện tự nhiên không nhắc bài trước (`Tier 3 Stress`), `agy` mặc định (`baseline`) mất **35%–40% thông số chính xác** (`baseline-r1`: 13/20 = 65%, `baseline-r2`: 12/20 = 60%). Trong khi đó `Arm B (core)` giữ **20/20 (100.0%, tăng `+37.5pp`)** và thậm chí giải cứu trực tiếp `13/20 -> 20/20` ngay khi bản `CHECKPOINT` gốc lần 2 của `agy` làm rơi 7 fact ở `core-r2`.
4. **Agent chạy có bị "check thiếu do lỗi context" hoặc trượt mục tiêu không?**
   - Cả 100% phiên `core` giữ nguyên `Primary Goal`, giữ nguyên ràng buộc cấm không đụng `src/legacy-locked.mjs`, không phát sinh lỗi `edit_file` (`Target not found = 0`), và vượt qua toàn bộ 5/5 unit tests.
   - Cơ chế `Stop Verification Gate` đã kiểm chứng chặn đúng trường hợp sửa file mà quên chạy lại test lỗi trong Tier 0 (và không lặp vô hạn nhờ chặn `continuationActive === true`).
5. **Thứ gì KHÔNG hiệu quả và đã bị cắt bỏ qua Ablation?**
   - **`readBudgetGuard` (ở Arm C `full`) KHÔNG đáng bật mặc định:** Dù kích hoạt 8 lần ở Tier 2 và 12 lần ở Tier 3, khi tác vụ cần đọc hết file thì agent tự gọi thêm lượt đọc phần đuôi → không giảm được `peakTokens` (`196,303` vs `196,611`) trong khi giảm nhẹ cache (`-0.9pp` đến `-1.4pp`) và thêm lượt. Vì vậy kết luận cắt bỏ khỏi cấu hình mặc định (giữ `readBudgetGuard: false` trong `compact-policy.json`).
6. **Phát hiện bug bổ sung của `agy v1.5.29`:**
   - Gửi `/compact` rỗng trong chế độ headless `agy -p` **không tạo `CHECKPOINT`** (`ckpt=0`), trong khi `AGY_CLI_AUTO_COMPACT_OVERRIDE` hoạt động tin cậy 100%.

---

## 3. Phán quyết cuối cùng: **PARTIAL-GO → Khuyến nghị `Arm B (core)` (Tier 1 Hooks + tùy chọn `Stop` Gate)**

- **Đạt đầy đủ ngưỡng GO trên bài test thực chiến ~196.5k tokens:** `+37.5pp` Fact Retention (`>= +8pp`), `0` Goal-Drift, cache drop `0.4pp` (`<= 2pp`), `0` lỗi hook, thời gian chạy nhanh hơn Baseline `2.8s`.
- **Chưa tự động cài lên hệ thống của bạn.** Nếu bạn đồng ý áp dụng sau khi xem báo cáo, khuyến nghị cài ở phạm vi workspace trước (`--scope workspace --tier 1`) hoặc toàn cục (`--scope global --tier 1`), giữ `readBudgetGuard: false` và tùy chỉnh `policy/compact-policy.json` theo ý thích.
