# Step 02 — Lõi Thống Nhất `CompactCore` (State Machine & Fail-Open)

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành
- **Phạm vi cô lập:** `F:\agy-compact-lab\core\` (0 thay đổi tới hệ thống)

## Kiến trúc đã triển khai
Thay thế thiết kế rời rạc bằng một lõi ESM thống nhất (`core/`) xử lý toàn bộ 5 sự kiện hook chính thức của Antigravity (`SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `Stop`):

- `core/policy-loader.mjs`: Đọc `compact-policy.json` theo thứ tự ưu tiên (`AGY_COMPACT_POLICY_PATH` → `<cwd>/.agents/compact-kit/compact-policy.json` → mặc định của kit), suy luận bề mặt (`cli`/`hub`/`ide`/`vscode`), hợp nhất sâu với giá trị mặc định an toàn.
- `core/state-store.mjs`: Lưu trạng thái phiên tại `<artifactDir>/compact-kit/state.json` kiểu ghi atomic (file tạm + `.bak` + retry 3 lần khi Windows bị khóa `EBUSY`/`EPERM`), tự phục hồi từ `.bak` nếu file chính hỏng JSON, tích hợp **Circuit Breaker** tự ngắt sau `3` lỗi liên tiếp trong `30` phút.
- `core/transcript-scanner.mjs`: Chỉ đọc phần đuôi (`256 KB` → tối đa `1 MB`) của `transcriptPath` để phát hiện `type: "CHECKPOINT"` mới và số liệu `input_tokens`/`cache_read_tokens` mà không tải file lớn vào RAM; hỗ trợ đọc đầu file để khôi phục `Primary Goal` nếu state bị hỏng.
- `core/goal-extractor.mjs`: Neo bất biến **Mục tiêu chính (`Primary Goal`)** và trích xuất tối đa 10 **Ràng buộc cứng/ràng buộc cấm** (hỗ trợ cả tiếng Việt & tiếng Anh + tag `GOAL:`/`RULE:`/`RESET_GOAL:`).
- `core/rehydrator.mjs`: Dựng gói Rehydration giới hạn cứng `<= 8,800` ký tự (`~2,200` tokens), ưu tiên giữ nguyên `Primary Goal` + `Hard Constraints` + `Active Unresolved Errors` trước, phần còn lại đọc tươi từ đĩa tối đa 5 file đang sửa (ưu tiên file có `edit_file`/`write_file`, gắn số dòng `L<n>:`).
- `core/engine.mjs`: State Machine hợp nhất:
  - `PreToolUse`: Bỏ hoàn toàn việc sửa chuỗi PowerShell; chỉ cung cấp `read_file` structured JSON guard dạng opt-in (`readBudgetGuard: false` mặc định).
  - `PostToolUse`: Cập nhật LRU file đang sửa, lỗi lệnh đang mở (`activeErrors`) và tự xóa cờ `editsSinceLastPass` khi lệnh kiểm chứng chạy pass.
  - `PreInvocation`: Tiêm gói Rehydration **đúng 1 lần** cho mỗi `CHECKPOINT` mới (`checkpoint.stepIndex > state.lastRehydratedCheckpointStep`); mọi lượt thường trả `{}` (0 byte thêm, bảo toàn 100% KV-cache).
  - `Stop`: Verification Gate chỉ chạy tối đa 1 lần khi `continuationActive === false`, `fullyIdle === true`, `terminationReason === "NO_TOOL_CALL"` và còn lỗi mở chưa chạy lại test sau lần sửa code cuối.
- `core/hook-entry.mjs`: Điểm vào duy nhất cho `hooks.json` với bọc `try/catch` fail-open, deadline timer `3500ms` và kiểm tra Circuit Breaker `< 5ms`, luôn xuất JSON hợp lệ + exit code `0`.

## Kiểm chứng
- `node --check` toàn bộ 7 module trong `core/` (0 lỗi cú pháp).
- Smoke test `hook-entry.mjs` với JSON mẫu cho `PreInvocation` trả `{}` và `EXIT: 0`.
