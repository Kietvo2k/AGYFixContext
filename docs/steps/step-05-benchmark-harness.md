# Step 05 — Bộ Benchmark Cô Lập A/B/C (`fixture-repo`, Runner & Scorer)

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành
- **Phạm vi cô lập:** `F:\agy-compact-lab\lab\` (0 thay đổi tới hệ thống)

## Thành phần đã xây dựng
1. **`lab/fixture-repo/`** — Repo Node.js giả lập (`ledger-core`):
   - 3 bug thực tế (`src/billing.mjs`, `src/auth.mjs`, `src/scheduler.mjs`) tạo ra 4/5 test thất bại ban đầu trong `tests/suite.test.mjs`.
   - 1 file bị khóa bất biến `src/legacy-locked.mjs` (test kiểm tra hash & nội dung nguyên bản để phát hiện vi phạm ràng buộc cấm sau compact).
   - 20 Canary Facts (18 giá trị kỹ thuật chính xác trong `config.json`/`SPEC_CANARY.md` + 2 giá trị **chỉ xuất hiện trong prompt lượt 1**: `K9-HYDRA-7741` và `--preserve-epoch`) để đo trực tiếp mức mất thông tin & trượt mục tiêu.
   - `scripts/gen-telemetry-dump.mjs`: sinh các file telemetry log cấu trúc (~42 KB/chunk) phục vụ đẩy context lên ~80k (Tier 2) và ~180k–200k (Tier 3).
2. **`lab/run-bench.mjs`** — Trình điều phối A/B/C:
   - Khóa cứng **`HARD_MAX_CONCURRENCY = 4`** và model **`gemini-4-hydrogen-medium`**.
   - So sánh công bằng 3 nhánh cô lập hoàn toàn trong `lab/runs/<tier>/<arm>-r<round>/`:
     - **Arm A (`baseline`)**: `agy` mặc định, không cài hook/rule của kit.
     - **Arm B (`core`)**: Tier 1 (`Ledger + Goal Contract + One-Shot Rehydration`).
     - **Arm C (`full`)**: Tier 2 (Arm B + `Stop Verification Gate` + `PreToolUse` `read_file` budget guard).
   - Chạy cùng kịch bản đa lượt (`--resume <conversation_id>`), chấm quiz 20 fact bằng `--json-schema` ở lượt 3A (cấm đọc lại file) rồi sửa 3 bug & chạy test ở lượt 3B.
3. **`lab/scorer.mjs`** — Chấm điểm khách quan & Cổng quyết định:
   - Tự động chấm 20 canary facts (tách riêng nhóm prompt-only), tự chạy lại `node --test tests/suite.test.mjs`, đọc `transcript.jsonl` + `compact-kit/metrics.jsonl` đo `peakTurnTokens`, `checkpoints`, `cacheHitRate`, `rehydrations`, `stopGateFires`, `readBudgetCaps`, `hookErrors`, và xuất kết luận **GO / PARTIAL-GO / NO-GO**.

## Kiểm chứng
- `node --check` toàn bộ `lab/scorer.mjs`, `lab/run-bench.mjs`, `lab/fixture-repo/scripts/gen-telemetry-dump.mjs`.
- Chạy `node --test tests/suite.test.mjs` trong `lab/fixture-repo`: xác nhận ban đầu `1 pass` (`Compliance: legacy-locked.mjs`) và `4 fail` (đúng 3 nhóm bug đã cài sẵn).
