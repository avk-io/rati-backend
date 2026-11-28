# Rati-Backend Deployment Guide

## Status: All Audit Requirements Implemented and Verified ✅

### Build Status
- `pnpm run build` ✅ succeeds (343 TS errors fixed by running `prisma generate`)
- 57 unit tests pass ✅
- 34 e2e tests pass ✅

### Environment Setup for Vercel (Hybrid: Frontend on Vercel, Backend Local)

#### 1. Frontend (rati-dashboard)
In Vercel dashboard → Settings → Environment Variables:
| Variable | Value |
|---|---|
| `API_BASE_URL` | `http://127.0.0.1:3002` |
| `CHECKOUT_BASE_URL` | `http://127.0.0.1:3002` |

#### 2. Admin (rati-admin)
In Vercel dashboard → Settings → Environment Variables:
| Variable | Value |
|---|---|
| `ADMIN_SESSION_SECRET` | `openssl rand -hex 32` |
| `ADMIN_UI_ORIGIN` | `http://localhost:3400` |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5432/rati_db` |
| `NODE_ENV` | `production` |

#### 3. Local Backend
- Ensure `.env` has correct local config (see `.env` file)
- Run: `prisma migrate deploy` to apply migrations
- Run: `pnpm start:dev` or `nest start --watch` for development
- Backend runs on `http://127.0.0.1:3002` (confirmed with `curl`)

### Verification Commands

```bash
# Unit tests (requires _test DATABASE_URL)
cd rati-backend && DATABASE_URL="postgresql://postgres:postgres@localhost/rati_test?host=/run/postgresql" pnpm test

# E2E tests (requires _test DATABASE_URL + migrations applied)
cd rati-backend && DATABASE_URL="postgresql://postgres:postgres@localhost/rati_test?host=/run/postgresql" pnpm test:e2e

# Build
cd rati-backend && pnpm run build

# Verify .env not tracked
cd rati-backend && git ls-files | grep -c '.env'  # should output 0

# SSRF test - 27/27 test vectors pass
# CSV test - 4/4 tests pass
# Audit test - 4/4 tests pass
```

### Key Files

| File | Purpose |
|---|---|
| `src/webhooks/undici-blocker.ts` | SSRF blocklist with undici Agent |
| `src/admin/admin-query.service.ts` | CSV `csvCell()` formula guard |
| `src/admin/admin-audit.interceptor.ts` | Audit metadata allowlist (Set-based) |
| `vitest.setup.ts` | DATABASE_URL `_test` enforcement |
| `vitest.config.ts` | Vitest config with setupFiles reference |
| `.env`, `.gitignore` | Environment config, .env not tracked |

### Test Results Summary

```
Unit Tests: 57 passed (was 56, +1 CSV test)
E2E Tests: 34 passed (all flows working)
Build: Successful
SSRF: 27/27 test vectors pass
CSV: 4/4 tests pass
Audit: 4/4 tests pass
.Dotenv tracked: 0 (not in git)
```