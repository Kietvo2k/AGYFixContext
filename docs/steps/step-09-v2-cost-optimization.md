# Step 09 — Nâng Cấp Kiến Trúc v2.0: Tối Ưu Chi Phí (Delta Rehydration + Duplicate-Read Blocker + Zero-Tax)

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành
- **Phạm vi cô lập:** `F:\agy-compact-lab\{core,bin,policy}\` (0 thay đổi tới hệ thống)

## Các nâng cấp đã triển khai
1. **Delta-Only Rehydration (`core/delta-rehydrator.mjs` + `core/transcript-scanner.mjs`):**
   - Bổ sung `readCheckpointFullText()` đọc trực tiếp nội dung đầy đủ của `CHECKPOINT #N` từ `transcript_full.jsonl` (fallback `transcript.jsonl`, cửa sổ đuôi tối đa `2 MB`, không tải toàn bộ file).
   - So khớp từng ràng buộc cứng, lỗi mở và các định danh/giá trị trong file `.json`/`.md`/code với nội dung `CHECKPOINT #N`.
   - **Zero-Injection Fast-Path:** Nếu `CHECKPOINT` gốc đã giữ đủ 100% thông tin → trả `null` (**0 token bơm thêm**). Nếu thiếu → chỉ bơm đúng các dòng/ràng buộc bị rơi mất (giới hạn cứng `maxDeltaChars: 3600` ≈ `~900` tokens thay vì `8800` ký tự ở v1.0).
2. **Idempotent Duplicate-Read Blocker (`core/engine.mjs` + `core/state-store.mjs`):**
   - Ghi nhận `readLedger` theo `(path, mtimeMs, ranges, checkpointStep)` (giới hạn O(1) tối đa 40 file).
   - Nếu trong cùng chu kỳ chưa compact và file trên đĩa **không đổi `mtimeMs`**, `PreToolUse` trên `read_file` chặn nhẹ (`decision: "deny"`) khi agent gọi đọc lặp lại y hệt cùng vùng file `>= 1024 bytes`.
   - Tự động xóa `readLedger` cho file khi có `edit_file`/`write_file`, và xóa toàn bộ `readLedger` ngay khi xuất hiện `CHECKPOINT` mới để không bao giờ chặn nhầm.
3. **Zero-Tax Short Mode (`bin/setup.mjs` + `policy/compact-policy.json`):**
   - Ở Tier 1 và Tier 2 (đã có hooks), không cài file rule nền `.agents/rules/compact-kit-contract.md` (chỉ giữ cho Tier 0 bản `agy` cũ) → tiết kiệm `~250` tokens × mọi lượt từ Turn 1.
   - Đưa `PreToolUse` (`matcher: read_file`) vào Tier 1, đồng thời đặt `readBudgetGuard: false` và `stopVerifyGate: false` mặc định cho cấu hình lõi gọn nhẹ.

## Kiểm chứng
- `node --check` toàn bộ `core/*.mjs` và `bin/*.mjs` (0 lỗi cú pháp).
- JSON `policy/compact-policy.json` hợp lệ, UTF-8 không BOM.
