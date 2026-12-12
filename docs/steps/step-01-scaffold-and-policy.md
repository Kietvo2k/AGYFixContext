# Step 01 — Khởi tạo Lab Cô Lập & Lớp Policy Tùy Biến

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành
- **Phạm vi cô lập:** `F:\agy-compact-lab\` (0 thay đổi tới file hệ thống / `~/.gemini/`)

## Mục tiêu bước 1
Thiết lập kho mã nguồn cô lập `AGYFixContext` (ESM thuần Node.js, không phụ thuộc package ngoài) và tách toàn bộ cấu hình hành vi, mẫu prompt, quy tắc neo mục tiêu sang thư mục `policy/` để người dùng tự do tùy chỉnh mà không cần sửa code lõi.

## File đã tạo
- `.gitignore`: Chặn `lab/runs/`, `*.log`, `*.bak`, `.env`, `cache/` khỏi lịch sử git.
- `package.json`: Định nghĩa module ESM và các script vận hành (`detect`, `check-updates`, `doctor`, `test`, `bench:*`).
- `policy/compact-policy.json`: Cấu hình tập trung cho toàn bộ công tắc tầng (`ledger`, `rehydration`, `goalAnchor`, `readBudgetGuard`, `stopVerifyGate`), ngưỡng token, regex neo ràng buộc cứng (Anh/Việt), Circuit Breaker (`maxConsecutiveErrors: 3`, `hookTimeoutMs: 3500`), và `surfaceOverrides` (`cli`, `hub`, `ide`, `vscode`).
- `policy/templates/rehydration.md`: Mẫu gói bơm lại ngữ cảnh 1 lần sau `CHECKPOINT`.
- `policy/templates/goal-contract.md`: Mẫu neo Mục tiêu chính & Ràng buộc cứng nguyên văn.
- `policy/templates/compact-manual-9sec.md`: Mẫu lệnh `/compact` thủ công 9 mục.
- `policy/rules/compact-kit-contract.md`: Rule nhẹ `< 500` tokens chuẩn YAML frontmatter (`trigger: always_on`, UTF-8 không BOM) dùng cho cả tầng fallback bản cũ (Tier 0).

## Kiểm chứng
- Xác thực cú pháp JSON của `package.json` và `policy/compact-policy.json`.
- Xác nhận toàn bộ file lưu UTF-8 không BOM (tránh lỗi bị bỏ qua trên Windows ở các bản Antigravity cũ).
