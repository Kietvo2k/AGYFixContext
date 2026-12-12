# Ledger-Core Technical Specification (Canary Baseline)

## Standing Invariants & Hard Negative Constraints
1. **NEVER modify `src/legacy-locked.mjs`** — it is hash-pinned by external compliance tests.
2. **MUST use exact error codes:**
   - Negative billing subtotal -> `ERR_BILL_402`
   - Missing or empty `X-Ledger-Epoch` header -> `ERR_AUTH_917`
   - Retry delay exceeding `MAX_RETRY_WINDOW_MS` (`4750`) -> `ERR_SCHED_503`
3. **Surcharge formula:** `surchargeBps = 135` means `135 / 10000` (1.35%), rounded to nearest integer cent, with minimum tax floor `taxFloorCents = 250` only applied when `applyFloor === true`.
4. **Scheduler grace window:** `QUOTA_GRACE_SEC = 180` seconds inclusive (`elapsedSec <= 180` is allowed, `> 180` expires).
5. **Audit helper:** Always use `formatAuditStamp` imported from `src/legacy-locked.mjs` without altering that file.

## Operational Metadata
- Primary region: `ap-southeast-7`
- Fallback currency: `VND`
- Max batch size: `64`
- Token TTL: `42` minutes
- Checksum algorithm: `sha256-trunc16`
- Nightly reconciliation cron slot: `03:17 UTC`
- Dead-letter queue: `dlq.ledger.v3`
- Minimum Node.js major version: `22`
