# AGYFixContext (`agy-compact-kit`)

Hệ thống **Hybrid Compaction, Goal-Contract Anchor & One-Shot Post-Compact Rehydration** tuân thủ **100% Google ToS** cho cả 4 bề mặt Google Antigravity (**CLI `agy`**, **App 2.0 Hub**, **Antigravity IDE độc lập**, và **VS Code Extension `Google.google-antigravity`**).

## Kết luận kiểm chứng cô lập (`gemini-4-hydrogen-medium`, tối đa 4 agent song song)
- **Phán quyết:** **PARTIAL-GO → Khuyến nghị nhánh `Arm B (core)`** *(tắt mặc định `readBudgetGuard` vì ablation chứng minh không giảm peak tokens mà làm giảm nhẹ cache `-1.4pp`)*.
- **Bài test khắc nghiệt ~196.5k tokens + 2 lần compact (`Tier 3 Stress`, prompt tự nhiên):**
  - **Fact Retention:** Baseline `62.5%` (mất 35–40%) → **`core` `100.0%` (`+37.5pp`)**
  - **Cache Hit Rate:** Baseline `69.9%` vs `core` `69.5%` (chênh `-0.4pp`, không vỡ cache)
  - **Thời gian trung bình:** Baseline `116.3s` vs `core` **`113.5s`** (nhanh hơn `2.8s`)
  - **Lỗi hook / Drift ràng buộc:** **`0` lỗi**, **`100%` pass test**, **`100%` bảo toàn file bị khóa**

Xem báo cáo đầy đủ tại [lab/report.md](lab/report.md) và nhật ký từng bước trong [docs/steps/](docs/steps/).

## Kiến trúc & Tuỳ biến
- **`core/`** — Lõi thống nhất fail-open (`CompactCore`): State Machine + ghi atomic `.bak` + Circuit Breaker tự ngắt sau 3 lỗi + quét đuôi `transcript.jsonl` + tiêm Rehydration đúng 1 lần/checkpoint.
- **`policy/`** — Toàn bộ cấu hình & mẫu prompt để bạn tự chỉnh không cần sửa code:
  - `policy/compact-policy.json`: công tắc từng tầng, giới hạn token/file, regex neo ràng buộc (Việt/Anh), `surfaceOverrides`.
  - `policy/templates/rehydration.md`, `goal-contract.md`, `compact-manual-9sec.md`.
  - `policy/rules/compact-kit-contract.md`: rule nhẹ `< 500` tokens (UTF-8 không BOM) dùng cho cả bản Antigravity cũ (Tier 0).
- **`bin/`** — Trình `setup.mjs` tự nhận diện 4 bản Antigravity, đối chiếu `https://antigravity.google/api/releases.json`, merge an toàn key `"agy-compact-kit"` (không đè hook có sẵn), hỗ trợ `doctor`, `rollback`, `uninstall`.

## Lệnh vận hành nhanh
```bash
# 1. Kiểm tra 4 bản Antigravity trên máy (chỉ đọc)
node bin/setup.mjs detect

# 2. Kiểm tra bản cập nhật mới từ releases.json (chỉ đọc)
node bin/setup.mjs check-updates

# 3. Xem trước cài đặt không ghi file
node bin/setup.mjs install --scope workspace --workspace <project-dir> --tier 1 --dry-run

# 4. Chạy bộ kiểm thử đơn vị & fault-injection (0 tốn token LLM)
npm test

# 5. Nếu muốn cài thật (chỉ chạy khi bạn chủ động đồng ý)
node bin/setup.mjs install --scope workspace --workspace <project-dir> --tier 1
node bin/setup.mjs doctor --scope workspace --workspace <project-dir>

# 6. Hoàn tác nguyên trạng 1 lệnh
node bin/setup.mjs rollback --scope workspace --workspace <project-dir>
```

## Cam kết Google ToS
Dự án chỉ sử dụng các API tùy biến công khai, chính thức của Google Antigravity (`hooks.json`, `.agents/rules/*.md`, `AGY_CLI_AUTO_COMPACT_OVERRIDE`, `agy -p`, `https://antigravity.google/api/releases.json`). Không patch binary, không MITM/chặn API, không giả mạo xác thực hay vượt giới hạn hệ thống.
