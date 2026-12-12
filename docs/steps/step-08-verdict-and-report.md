# Step 08 — Kết Luận Cuối Cùng (PARTIAL-GO → `Arm B core`), Báo Cáo & Kiểm Chứng Cô Lập

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành toàn bộ 8 bước
- **Phán quyết cuối cùng:** **PARTIAL-GO → Khuyến nghị nhánh `Arm B (core)`** (`Ledger + Goal Contract + One-Shot Post-Compact Rehydration`, giữ `readBudgetGuard: false`).

## Tóm tắt bằng chứng định lượng
- **Tier 0 (Unit & Fault Injection):** `8/8 PASS`, `0 fail` (kiểm chứng lại lần cuối sau mọi chỉnh sửa).
- **Tier 1 (~23k, không compact):** `0` lỗi, không cản trở phiên ngắn (`core` 100% retention, 100% pass, cache chênh `-0.5pp`).
- **Tier 2 (~109k, 1 compact):** `core` bơm đúng 1 lần/checkpoint (`rehyd=1`), cache chênh `-0.1pp`, phát hiện bug `/compact` rỗng trong `agy -p`.
- **Tier 3 & Tier 3 Stress (~196.5k, 2 lần compact liên tiếp):**
  - Chứng minh `agy` mặc định mất **35%–40% thông số chính xác** ở ngữ cảnh tự nhiên (`baseline`: `62.5%` trung bình), trong khi **`core` giữ 100.0% (`+37.5pp`)**, cache `69.5%` vs `69.9%` (`-0.4pp`), thời gian chạy nhanh hơn Baseline (`113.5s` vs `116.3s`), `0` lỗi hook.
  - Ablation chứng minh `readBudgetGuard` ở Arm C không giảm peak tokens mà làm tụt cache `-1.4pp` → giữ tắt mặc định.

## Xác nhận cô lập hệ thống (Zero System Touch)
- `~/.gemini/config/hooks.json` giữ nguyên vẹn (chỉ còn `orca-status`, không có key `agy-compact-kit`).
- `~/.gemini/antigravity-cli/settings.json` không bị thay đổi trong suốt 8 bước.
- Toàn bộ mã nguồn, báo cáo và 8 bước commit đã lưu gọn trên `https://github.com/Kietvo2k/AGYFixContext`.
