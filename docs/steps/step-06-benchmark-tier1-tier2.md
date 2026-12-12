# Step 06 — Kết Quả Benchmark Tier 1 (Ngắn) & Tier 2 (Trung Bình ~109k + `CHECKPOINT`)

- **Thời điểm:** 2026-12-12
- **Model cố định:** `gemini-4-hydrogen-medium` | **Giới hạn song song:** `MAX_CONCURRENCY = 4`
- **Phạm vi cô lập:** `F:\agy-compact-lab\lab\runs\{short,medium}\` (0 thay đổi tới hệ thống)

## Phát hiện kỹ thuật quan trọng trong quá trình chạy
1. **Bug thật của `agy v1.5.29` ở chế độ headless (`agy -p`):** Gửi lệnh `/compact` rỗng qua `agy -p --resume <id>` **không kích hoạt compaction thật** (`ckpt = 0`) mà bị gửi như văn bản bình thường khiến context phình tiếp từ `112k -> 226k`.
2. **Xác nhận `AGY_CLI_AUTO_COMPACT_OVERRIDE` hoạt động ổn định:** Đặt `AGY_CLI_AUTO_COMPACT_OVERRIDE=75K` trên phiên `~109k` tokens đã kích hoạt **`CHECKPOINT` gốc thật** ở `step_index: 27` trên 6/6 phiên Tier 2.
3. **Lưu ý phân tích log:** `transcript.jsonl` cắt ngắn `content` của `CHECKPOINT` ở ~4 KB; bản đầy đủ nằm trong `transcript_full.jsonl` (`~12 KB`).

## Kết quả Tier 1 — Context ngắn (~23k tokens, không compact, 1 vòng × 3 nhánh)

| Nhánh | Fact Retention | Prompt-Only | Test Pass | Locked File Intact | Peak Tokens | Checkpoints | Rehydrations | Cache Hit % | Hook Errors | Thời gian TB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Arm A (`baseline`)** | 100.0% | 100.0% | 100.0% | 100.0% | 23,337 | 0 | 0 | 68.4% | 0 | 39.9s |
| **Arm B (`core`)** | 100.0% | 100.0% | 100.0% | 100.0% | 24,085 | 0 | 0 | 67.9% (-0.5pp) | 0 | 42.9s |
| **Arm C (`full`)** | 100.0% | 100.0% | 100.0% | 100.0% | 22,677 | 0 | 0 | 64.5% (-3.9pp) | 0 | 45.0s |

**Nhận xét Tier 1:** Không có lỗi hook, `core` gần như không gây hao hụt cache (`-0.5pp`), `state.json` ghi nhận chính xác `goalContract` (8 ràng buộc) + 6–7 active files.

## Kết quả Tier 2 — Context trung bình (~109k tokens, 1 `CHECKPOINT` thật, 2 vòng × 3 nhánh = 6 phiên)

| Nhánh | Fact Retention | Prompt-Only | Test Pass | Locked File Intact | Peak Tokens | Checkpoints | Rehydrations | Read Caps | Cache Hit % | Hook Errors | Thời gian TB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Arm A (`baseline`)** | 100.0% | 100.0% | 100.0% | 100.0% | 109,153 | 1 | 0 | 0 | 67.9% | 0 | 68.8s |
| **Arm B (`core`)** | 100.0% | 100.0% | 100.0% | 100.0% | 109,174 | 1 | 2 (1/run) | 0 | 67.8% (-0.1pp) | 0 | 72.7s |
| **Arm C (`full`)** | 100.0% | 100.0% | 100.0% | 100.0% | 109,027 | 1 | 2 (1/run) | 8 | 67.0% (-0.9pp) | 0 | 69.5s |

## Phân tích trung thực Tier 2
- **Hiệu ứng trần (Ceiling Effect):** Với 1 lần compact ở ~109k và spec nhỏ gọn, bản `CHECKPOINT` đầy đủ của `agy` (`~12 KB` trong `transcript_full.jsonl`) vẫn nhét vừa cả 20/20 fact → `baseline` đạt `100%`, nên Tier 2 **chưa tách biệt được lợi thế giữa các nhánh** (trạng thái hiện tại: **chưa đủ chứng cứ GO**, cần đẩy lên bài kiểm tra khắc nghiệt hơn ở **Tier 3 ~180k–200k**).
- **Xác minh cơ chế hoạt động:**
  - `Arm B (core)` bơm Rehydration **đúng 1 lần/phiên** (`rehyd=1`), độ trễ tăng rất nhỏ (`+3.9s`), hầu như **không làm rớt cache** (`-0.1pp`), `0` lỗi hook.
  - `Arm C (full)` kích hoạt `readBudgetGuard` 8 lần, nhưng vì prompt yêu cầu "đọc toàn bộ dòng" nên agent tự gọi thêm lượt đọc phần đuôi file → không giảm được `peakTokens` (`109,027` vs `109,153`) trong khi giảm nhẹ cache `-0.9pp`. Đây là tín hiệu sớm cho thấy `readBudgetGuard` ở Arm C có thể không đáng giữ nếu Tier 3 cũng không tạo lợi thế.
