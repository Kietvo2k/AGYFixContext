# Step 10 — Unit Tests & Fault-Injection cho v2.0 (10/10 PASS)

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành (**10/10 pass, 0 fail**, thời gian `867.9ms`)
- **Phạm vi cô lập:** Toàn bộ chạy trên `os.tmpdir()` (0 tác động tới hệ thống)

## Kiểm thử bổ sung (`tests/v2-cost-opt.test.mjs`)
1. **Delta Rehydration Zero-Injection Fast-Path:** Khi `transcript_full.jsonl` `CHECKPOINT #10` đã giữ đủ 100% key/value & ràng buộc → `PreInvocation` trả `{}` (**0 token bơm thêm**) và tăng `state.deltaSkips = 1`.
2. **Delta Rehydration Surgical Rescue:** Khi `CHECKPOINT #25` làm rơi 2 giá trị (`dlq.ledger.v3`, `03:17 UTC`) → chỉ bơm đúng 2 dòng thiếu (gói `< 900` ký tự, không bơm lặp `surchargeBps` hay `K9-HYDRA-7741` đã có sẵn).
3. **Duplicate-Read Blocker:**
   - Lượt đọc đầu (`L1-50`) → `allow`.
   - Đọc trùng hoặc tập con (`L10-40`, cùng `mtimeMs`, chưa compact) → `deny` kèm thông báo Cost Guard.
   - Đọc vùng dòng khác (`L51-100`) → `allow`.
   - Sau khi file đổi `mtimeMs` trên đĩa → `allow` ngay.
   - Sau khi xuất hiện `CHECKPOINT` mới → tự xóa `readLedger`, đọc lại `L1-50` → `allow` ngay.
4. **Zero-Tax Short Mode (`tests/detector-installer.test.mjs`):** Xác nhận Tier 1 & Tier 2 không tạo file rule nền `compact-kit-contract.md`, trong khi Tier 0 (bản cũ) vẫn tạo bình thường.

## Lỗi phát hiện & đã sửa ngay trong bước kiểm thử
- Phát hiện `core/delta-rehydrator.mjs` ban đầu chưa kiểm tra sự vắng mặt của `Primary Goal` trong `CHECKPOINT` gốc (làm fail bài test double-corrupt self-heal). Đã bổ sung kiểm tra độ phủ `Primary Goal` (`hitRatio < 0.6` → bơm lại `- Primary Goal: ...`) và chạy lại **10/10 PASS**.
