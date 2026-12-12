# Step 03 — Trình Detect 4 Bề Mặt Antigravity, Ma Trận Phiên Bản & Installer An Toàn

- **Thời điểm:** 2026-12-12
- **Trạng thái:** Hoàn thành
- **Phạm vi cô lập:** `F:\agy-compact-lab\bin\` (chỉ chạy chế độ `detect` / `check-updates` chỉ đọc và `--dry-run`, 0 thay đổi tới hệ thống)

## File đã tạo
- `bin/surface-detector.mjs`:
  - Tự nhận diện đầy đủ 4 bản Antigravity: `cli` (`agy`), `hub` (Antigravity 2.0 App chỉ có chat), `ide` (Antigravity IDE độc lập), và `vscode` (extension chính thức `Google.google-antigravity`, tách bạch với extension bên thứ 3).
  - Xây dựng **Ma trận tương thích phiên bản (`computeCapabilityTier`)**:
    - `Tier 0` (Legacy / Rules-Only): bản cũ không đủ ổn định hook → chỉ dùng rule Markdown `< 500` tokens.
    - `Tier 1` (Core Stable Hooks): CLI `>= 1.2.15`, App `>= 2.21.0`, IDE `>= 2.5.0`, VS Code Ext `>= 1.0.0` → bật `SessionStart`, `PostToolUse`, `PreInvocation`.
    - `Tier 2` (Full Guarded Mode): CLI `>= 1.5.15`, App `>= 2.35.0` → bật đầy đủ kèm `Stop` Verification Gate và `PreToolUse` `read_file` guard opt-in.
  - Theo dõi bản phát hành qua feed công khai chính thức `https://antigravity.google/api/releases.json` (cache cục bộ 24h, hoạt động offline an toàn).
- `bin/setup.mjs`:
  - Hỗ trợ đầy đủ lệnh: `detect`, `check-updates`, `install`, `doctor`, `rollback`, `uninstall`.
  - Ghi file **UTF-8 không BOM**, đường dẫn sạch không ngoặc kép để tránh lỗi Windows trên các bản App cũ.
  - Khi cài, chỉ merge đúng key `"agy-compact-kit"` vào `hooks.json` (bảo toàn 100% hook có sẵn như `orca-status`), sao lưu `.pre-compact-kit.<ts>.bak` và ghi `compact-kit-manifest.json` để phát hiện **version-drift** sau khi Antigravity update.

## Kiểm chứng thực tế (chỉ đọc)
- `node bin/setup.mjs detect` nhận diện đúng `cli 1.5.29` (Tier 2), `hub 2.39.0` (Tier 2), `ide 2.5.5` (Tier 1), `vscode absent`.
- `node bin/setup.mjs check-updates` đối chiếu trực tiếp với `https://antigravity.google/api/releases.json` phát hiện chính xác bản cập nhật mới (`hub 2.39.0 -> 2.40.0`, `ide 2.5.5 -> 2.10.0`, `cli 1.5.29` mới nhất).
- `node bin/setup.mjs install --scope global --dry-run` xác nhận không ghi file nào lên hệ thống.
