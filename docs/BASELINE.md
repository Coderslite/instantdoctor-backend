# Baseline: test, lint and typecheck results before Mama Cares work

Recorded 2026-12-17, before any code change in any repo. Every later phase is compared against this.
A check that passes here and fails later is a stop-and-ask.

Toolchain: Node v26.13.0, TypeScript 5.9.3, Flutter 3.47.9 (stable), Next.js 16.3.8.

## Summary

| Repo | Check | Result | Notes |
| --- | --- | --- | --- |
| instantdoctor-backend | `npm run typecheck` | ✅ pass | |
| instantdoctor-backend | `npm run lint` | ✅ pass | |
| instantdoctor-backend | `npm test` (unit + integration) | ✅ **48 files, 352 tests, all pass** (142 s) | Run against local `instant_doctor_test` on MAMP MySQL :8889 |
| instantdoctor_patient | `flutter test` | ✅ **140 tests, all pass** | |
| instantdoctor_patient | `flutter analyze` | ⚠️ exit 1: 1,206 issues | **All 1,060 errors and 71 warnings are inside the vendored `zego_uikit_signaling_plugin-2.8.20/` folder.** `lib/` and `test/` have 0 errors, 0 warnings and 74 infos. Already there; not app code. |
| mama_cares | `flutter analyze` | ✅ no issues | |
| mama_cares | `flutter test` | ❌ **17 pass, 1 fail** | Already failing: `test/app_flow_test.dart` "tabs switch and keep state" expects the text "Blood pressure" at line 56 and finds none. |
| instantdoctor_admin | `eslint` | ❌ 1 error, 7 warnings | Already failing: `components/admin/fees-page.tsx:49` react-hooks "setState synchronously within an effect". Warnings are `<img>` vs `next/image`. The admin repo has no CI. |
| instantdoctor_admin | `tsc --noEmit` | ✅ pass | |
| instantdoctor_admin | `next build` | ✅ pass | |
| instantdoctor_web | `eslint` | ✅ pass | |
| instantdoctor_web | `tsc --noEmit` | ✅ pass after `next build` | It fails before a build (`LayoutProps` not found), because Next generates route types during the build. Always run tsc after the build. |
| instantdoctor_web | `next build` | ✅ pass | It logs `[blog] http://localhost:4000/api/v1/blog/sitemap failed: fetch failed` twice because no local API was running. The build still succeeds. |

## How each was run (safety notes)

- **Backend tests** were run with
  `DB_TARGET=local DATABASE_URL=mysql://root:root@127.0.0.1:8889/instant_doctor_test STRIPE_SECRET_KEY= PAYSTACK_SECRET_KEY= FLUTTERWAVE_SECRET_KEY= DATABASE_URL_LIVE= npx vitest run`.
  - `tests/global-setup.ts` refuses any database URL without `_test` in it, and `tests/setup.ts` forces `MAIL_DRIVER=log`, `ENABLE_PUSH=false` and `STORAGE_DRIVER=local`.
  - **The backend `.env` contains live Stripe and Paystack secret keys (`sk_live_…`), `NODE_ENV=production`, `MAIL_DRIVER=smtp` and `STORAGE_DRIVER=r2`.** Vitest does not load `.env` (nothing in `src/` or `tests/` imports dotenv), but the keys were blanked on the command line anyway. Keep doing this for every test run.
  - Earlier, with MySQL down, unit tests alone were run with a scratchpad-only vitest config without the DB global setup: 10 files and 83 tests passed. No repo file was changed for this.
- **Next.js builds:** `instantdoctor_web/.env.local` points `INSTANTDOCTOR_API_URL` at `http://localhost:4000/api/v1`. The admin has no `.env.local`, so `next.config.ts` defaults to localhost. **Both apps fall back to the live API (`https://apii.instantdoctor.co/api/v1`) when the variable is unset** (`instantdoctor_web/lib/blog/api.ts:4`, `app/actions.ts:90`, `app/(site)/become-a-provider/page.tsx:25`). Build only with the variable set to local.
- `next build` writes `.next/`, which is gitignored. No other files were written.

## Working-tree state at baseline

| Repo | Branch / HEAD | Uncommitted changes |
| --- | --- | --- |
| instantdoctor-backend | `a5f341f` chore: download analytics added | clean (only `docs/` added by this audit) |
| instantdoctor_patient | `595db5e` chore: hmo feature added | **628 entries already uncommitted** (owner's own: `analysis_options.yaml` excludes `build/`, `android/` and `ios/`; `android/gradle.properties`; deleted `android/build` and `ios/build` artefacts). Left untouched. |
| mama_cares | `3ace6b8` initial commit | clean |
| instantdoctor_admin | `5a8ac82` feat: download analytics added | clean |
| instantdoctor_web | `63e372a` feat: download analytics added | clean |

## Things the baseline could not cover

- **The patient app's fake-API tests cannot run against the backend.** `test/support/fake_api.dart` is an in-memory `ApiClient` stand-in with canned answers per `METHOD /path`; it never makes HTTP calls. Proposal for Phase 1: add backend contract tests that pin the response shape of every endpoint the patient app calls (listed in `SYNC_MAPPING.md` §4), and run the existing 352 tests before and after each change.
- **The doctor app ("Instant Doctor Specialist", `com.instantdoctor.spec`) is a live client that is not among the five repos.** It uses the doctor-only endpoints (`/appointments/open`, `/:id/accept`, `/:id/status`, prescriptions, `/doctor-earnings`, `/doctors/me/certificate`) and the socket events. Nothing can be verified against it, so the doctor-facing contract must stay frozen.
- **No staging environment exists.** `.github/workflows/deploy.yml` has a single `production` environment, and there is no staging URL in any repo.

## Deploy facts relevant to every later phase (read from `.github/workflows/deploy.yml`)

- **Any push to `main` of the backend deploys to production automatically**: typecheck, lint, Docker build, then SSH to EC2.
- **The deploy runs `node dist/db/migrate.js` against the production database on every deploy.** So any migration committed to `main` is applied to live as soon as it is pushed. The CI gate is only typecheck and lint; **CI does not run the test suite.**
- Health check: `https://apii.instantdoctor.co/health`, 30 tries, 2 s apart.
- The admin's cold-start retry comment (`lib/admin-api.ts`) refers to Render free-tier wake-ups. The backend now deploys to EC2, so 502/503/504 now most likely mean a deploy restart, not a cold start. The retry logic is still harmless.
