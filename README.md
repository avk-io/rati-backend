# Rati API

Rati is a hosted Cash-on-Delivery checkout plus a shipping dashboard for D2C
brands. This repository is the NestJS API: brand-scoped checkout sessions, OTP
verification, orders, courier booking through adapters, NDR/returns, wallet
ledger, signed outbound webhooks and authenticated courier tracking callbacks.

The brand integration contract is documented in
[`../shiprocket/integration-doc.md`](../shiprocket/integration-doc.md) (or your
copy of it). The deployment runbook lives in `../rati-stack/RUNBOOK.md`.

## What is deliberately not implemented

These were removed rather than simulated:

- real courier integrations — booking, AWBs and labels are implemented behind a
  `CourierAdapter` interface, but this pilot ships only demo adapters. Every
  demo quote, shipment and label is marked **Demo**;
- live commercial courier rates (the demo adapters use a fixed table and
  `/blue-dart/rates` returns slab estimates marked `estimate: true`);
- store-channel sync (Shopify/WooCommerce) — returns `501 Not Implemented`;
- wallet self-serve recharge and automatic shipment debit;
- multi-user dashboard roles;
- pre-paid payments. Hosted checkout is COD-only in this pilot.

## Requirements

- Node.js 22
- PostgreSQL 16
- pnpm 12 (`pnpm-lock.yaml` is the source of truth)

## Local setup

```bash
pnpm install
cp .env.example .env      # fill DATABASE_URL and the integrations you use
pnpm exec prisma generate
pnpm exec prisma migrate deploy
pnpm run start:dev        # http://localhost:3002
```

`OTP_DEV_MODE=true` returns the OTP to the caller and logs it. It is rejected
when `NODE_ENV=production`, as is a missing MSG91 key.

If your local Postgres listens only on a Unix socket, use a URL like:

```bash
DATABASE_URL='postgresql://user:password@localhost/dbname?host=/run/postgresql'
```

## Environment

Start from `.env.example`. The API validates configuration at boot and refuses
to start with invalid values. Production requires:

`DATABASE_URL`, `API_PUBLIC_URL`, `CHECKOUT_BASE_URL`, `CORS_ORIGINS`,
`MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`.

Both public URLs must be `https://` in production.

## Scripts

```bash
pnpm run start:dev          # watch mode
pnpm run build              # compile to dist/
pnpm run start:prod         # node dist/main.js
pnpm test                   # unit tests
pnpm run test:e2e           # e2e tests (needs a migrated database)
pnpm run lint               # oxlint
pnpm run db:deploy          # prisma migrate deploy
pnpm run db:status          # prisma migrate status
pnpm run db:seed            # demo data; refuses unless SEED_DEMO_DATA=true
pnpm run brand:create       # create a brand + wallet + API key
```

`brand:create` reads `BRAND_*` variables (see `.env.example`), prints the API key
and webhook signing secret once, and stores only a SHA-256 hash of the key.

## API surface (selected)

Public (no brand API key):

- `GET /health`, `GET /health/ready`
- `GET /checkout.js`
- `GET /checkout/session/:sessionId` (the session id is the capability)
- `POST /checkout/send-otp`, `POST /checkout/verify-otp`
- `POST /checkout/order` (session id + verified phone are checked)
- `POST /webhooks/tracking` (`X-Tracking-Secret`)

Server-to-server (`X-API-Key`):

- `POST /checkout/sessions`
- `GET/POST/PATCH /orders`, `POST /orders/:id/cancel`
- `GET /couriers`, `POST /shipping/options`, `POST /shipping/rates`
- `POST /orders/:orderRef/book`, `GET /orders/:orderRef/label`
- `GET/PATCH /shipments`, `/ndr`, `/returns`
- `GET /customers`, `/wallet/balance`, `/wallet/ledger`
- `GET/PATCH /brand`, `POST /brand/api-key`
- `GET /blue-dart/rates` (estimates)
- `POST /webhooks/orders`

All tenant resources are filtered by the brand attached to the API key. Query
string API keys are rejected.

## Tests

```bash
pnpm test
DATABASE_URL=... pnpm run test:e2e
pnpm exec tsc -p tsconfig.build.json --noEmit
```

## Production

See `../rati-stack/RUNBOOK.md`. The image runs `prisma migrate deploy` in its
entrypoint before starting the server. Health checks use `/health/ready`.
