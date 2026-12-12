# Step 04 — Kiểm Thử Tier 0: Unit Tests & Fault-Injection (0 Token LLM)

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành (**8/8 pass, 0 fail**, tổng thời gian `880.9ms`)
- **Phạm vi cô lập:** Toàn bộ test dùng thư mục tạm `os.tmpdir()` (`--home-override`), 0 tác động tới `~/.gemini/`.

## Bộ kiểm thử đã tạo
1. `tests/engine.test.mjs`:
   - Kiểm tra neo `Goal Contract` (Anh/Việt), theo dõi LRU file đang sửa & lỗi đang mở, tiêm Rehydration **đúng 1 lần** cho `CHECKPOINT #20`, trả `{}` ở lượt kế tiếp cùng checkpoint (bảo toàn KV-cache), và tái kích hoạt khi có `CHECKPOINT #45`.
   - Kiểm tra `Stop Verification Gate`: chỉ nhắc `continue` tối đa 1 lần khi sửa code mà lỗi chưa pass, chặn vòng lặp khi `continuationActive: true`, và cho dừng sạch sau khi test pass.
   - Kiểm tra `PreToolUse` `read_file` budget guard: tắt mặc định (`false`), chỉ cắt có cấu trúc (`StartLine: 1, EndLine: 220`) khi bật opt-in trên file > 32 KB chưa có giới hạn dòng.
2. `tests/fault-injection.test.mjs`:
   - Phá hỏng `state.json` → tự phục hồi từ `state.json.bak`.
   - Phá hỏng cả `state.json` lẫn `state.json.bak` + chèn dòng lỗi vào `transcript.jsonl` → tự khôi phục `Primary Goal` & ràng buộc từ đầu `transcript.jsonl`.
   - Bơm stdin lỗi cú pháp vào `core/hook-entry.mjs` (`PreToolUse`, `Stop`) → luôn fail-open (`{"decision":"allow"}` / `{"decision":"stop"}`, exit code `0`).
   - Kích hoạt **Circuit Breaker** sau 3 lỗi liên tiếp → lượt tiếp theo bypass tức thì, trả `{}`.
3. `tests/detector-installer.test.mjs`:
   - Kiểm tra Ma trận năng lực trên các bản cũ & mới của cả 4 bề mặt (`cli`, `hub`, `ide`, `vscode`).
   - Cài vào `fakeHome` đã có sẵn hook `orca-status`: xác nhận giữ nguyên `orca-status`, ghi UTF-8 **không BOM**, `doctor` pass 100% (gồm smoke test cả 4 event hook), `rollback` khôi phục nguyên bản byte-for-byte, `Tier 0` chỉ ghi rule không đụng `hooks.json`, và `uninstall` gỡ sạch đúng key `agy-compact-kit`.

## Kết quả chạy thực tế
```text
Command: node --test "F:\agy-compact-lab\tests\*.test.mjs"
Result:  tests 8 | pass 8 | fail 0 | duration_ms 880.85
```
