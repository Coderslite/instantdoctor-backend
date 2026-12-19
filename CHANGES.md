# CHANGES: Mama Cares maternal module (Phase 1, backend)

Working tree only. **Nothing is committed or pushed.** Pushing `main` deploys to production and runs migrations there automatically (see `docs/BASELINE.md`), so do not push until the migration is reviewed and `docs/RELEASE_PLAN.md` exists.

## Owner decisions applied (2026-12-17)

- Maternal consultations are **priced separately and managed by the admin**: set in USD, converted by the **existing** regional rules (50% African discount, live FX, rounding). They are stored as rows in `appointment_packages` with the new nullable `programme = 'maternal'`.
- **No staging**: run and test locally first.
- Every other recommendation in `docs/SYNC_MAPPING.md` §9 is accepted.

## Result against the baseline

| Check | Baseline | Now |
| --- | --- | --- |
| `npm run typecheck` | pass | pass |
| `npm run lint` | pass | pass |
| `npm test` | 48 files, 352 tests pass | **51 files, 382 tests pass** (+8 contract tests, +22 maternal tests). No previously passing test changed status. |

## Migration `drizzle/0042_maternal.sql` (**needs your review before it runs anywhere but local**)

Hand-written, like 0017–0041. drizzle snapshots stop at 0016, so `drizzle-kit generate` would re-emit 25 migrations; **do not run `db:generate`**.
It has been applied only to the local test database `instant_doctor_test`, by the test global setup. Additive only:

- `ALTER TABLE appointment_packages ADD programme varchar(32)`: nullable, no default. Existing rows stay `NULL` (= Instant Doctor).
- New tables: `maternal_pregnancies`, `maternal_visits`, `maternal_vitals`, `maternal_alerts`, `maternal_content`, `maternal_waitlist`, with their own indexes and foreign keys to `users`, `admins` and `appointments`.
- No existing column is dropped, renamed, retyped, re-defaulted or made NOT NULL. No ENUM on an existing table is changed.

## Files that touch shared code (each change is additive)

| File | Change | Effect on live clients |
| --- | --- | --- |
| `src/routes.ts` | +1 import, +2 mounts: `/admin/maternal` (before `/admin`) and `/maternal` | New prefixes only; no existing prefix overlaps |
| `src/db/schema/appointments.ts` | + nullable `programme` column on `appointmentPackages` | None |
| `src/db/schema/index.ts` | + `export * from './maternal.js'` | None |
| `src/config/env.ts` | + `MATERNAL_ENABLED` (default `false`) | None: the module is dark unless set |
| `src/lib/admin-access.ts` | + `maternal` area; clinical `manage`, operations and support `view`; + 6 path rules for `/maternal/*` | `GET /admin/me` `permissions` gains a `maternal` key for those roles (additive). The admin app's mirror (`instantdoctor_admin/lib/admin-access.ts`) is updated in Phase 3. |
| `src/modules/appointments/appointments.service.ts` | `listPackagesForUser(userId, programme = null)`: also filters `programme IS NULL` by default | `GET /appointments/packages` returns exactly what it returned before (all existing rows are NULL). Booking, pricing, holds, HMO and payment code are **unchanged**. |
| `src/modules/admin/admin.service.ts` | `listAppointmentPackages()` filters `programme IS NULL`; imports `isNull` | `GET /admin/appointment-packages` lists only Instant Doctor packages, as before. Each item gains a `programme: null` field (additive). |
| `src/docs/openapi.ts`, `src/docs/components.ts` | + 34 operations, 2 tags, `Maternal*` components | Docs only |
| `tests/helpers.ts` | + 6 maternal tables in the truncate list | Tests only |
| `drizzle/meta/_journal.json` | + entry `0042_maternal` | Migration order |
| `.env.example` | + `MATERNAL_ENABLED=false` | Docs only |

**Phase 1 did not touch** payments, webhooks, providers, wallet, pricing, payouts, doctor earnings, the realtime gateway, socket events, push payload types used today, mail templates, blog, care-summary, download-clicks, waitlist or auth. **Phase 2 (below) adds new branches to payments, fulfilment, booking and the gateway**, each approved by the owner on 2026-12-17.

## New files

- `src/db/schema/maternal.ts`: six tables.
- `src/modules/maternal/maternal.clinical-config.ts`: **the one file with every clinical value. PENDING CLINICAL SIGN-OFF.**
- `src/modules/maternal/maternal.assignment.ts`: automatic doctor assignment. A new pregnancy gets the eligible doctor caring for the fewest active or postpartum mothers; ties go to whoever was assigned longest ago. Eligible means an active doctor with a doctor profile. The setting lives in `app_settings` key `maternal_assignment` `{ "specialties": [] }`: empty means every doctor takes a turn (today). Once obstetricians join, set e.g. `["Obstetric"]` and only doctors whose specialization contains one of the given words take turns; if none match, it falls back to every doctor and logs a warning. Admins can still reassign. No migration.
- `src/modules/maternal/maternal.flags.ts`: runtime flags in `app_settings` key `maternal_flags` (`app`, `admin`, `landing`, `waitlist`, `notifyDoctors`; all default false) and the `MATERNAL_ENABLED` kill-switch.
- `src/modules/maternal/maternal.schemas.ts`, `maternal.service.ts`, `maternal.routes.ts`.
- `tests/integration/contracts.test.ts`: pins today's shapes of `/appointments/packages`, `/admin/appointment-packages`, `/settings`, `/admin/me`, `/subscriptions/family`, `/waitlist`, `/download-clicks`, `/blog/posts` and `/care-summary`, and checks that Mama Cares is dark by default. **It passed against the unchanged code before any maternal code was written.**
- `tests/integration/maternal.test.ts`.

## Endpoints added

Public: `GET /maternal/config` (flags plus clinical values), `POST /maternal/waitlist`, `GET /maternal/content`.
Patient (role `user`): `GET/PUT /maternal/pregnancy`, `POST /maternal/pregnancy/delivery`, `GET /maternal/visits`, `PATCH /maternal/visits/:id`, `GET/POST /maternal/vitals`, `GET/POST /maternal/alerts`, `GET /maternal/packages`, `POST /maternal/appointments` (Idempotency-Key; then the unchanged `POST /payments {purpose:"appointment"}` and `/verify`).
Doctor (role `doctor`): `GET /maternal/doctor/patients`, `PUT /maternal/doctor/patients/:id/high-risk`. **Only a doctor caring for the patient** (assigned, or with a consultation) can set high-risk; there is no admin or patient route for it.
Admin: `GET/PUT /admin/maternal/flags` (settings area), `GET/PUT /admin/maternal/assignment` (maternal area), `GET /admin/maternal/patients[/:id]`, `PATCH /admin/maternal/patients/:id` (assign doctor), `GET /admin/maternal/alerts`, `POST /admin/maternal/alerts/:id/{acknowledge,escalate,resolve}`, `GET/POST/PATCH /admin/maternal/packages`, `GET /admin/maternal/appointments`, `GET/POST/PATCH/DELETE /admin/maternal/content`, `GET /admin/maternal/waitlist`.

## How it stays off

- `MATERNAL_ENABLED` unset or false (the default, and production today): every maternal route answers `404 FEATURE_DISABLED`, and `GET /maternal/config` reports all off.
- With it on, each surface still needs its runtime flag. Admins flip these via `PUT /admin/maternal/flags`, which takes effect within 15 s and needs no deploy.
- Doctor push for alerts (`notifyDoctors`) stays off until the doctor app is confirmed to cope with push `data.type = "maternal_alert"`. **The doctor app is not in these repos.** Locally, `integrations/push.ts` already blocks pushes to every doctor except `TEST_DOCTOR_PUSH_EMAIL`.

## Clinical values pending sign-off (all in `maternal.clinical-config.ts`)

Blood pressure: attention ≥140/90, urgent ≥160/110 · weight gain ≥2 kg/week against a reading 4–10 days earlier · fetal movements: fewer than 10 in at least 120 minutes from week 28 is urgent (**this conflicts with the app copy "not a target number"; the reviewer must decide**) · glucose: attention >7.8 mmol/L · due date = LMP + 280 days · antenatal weeks 12/20/26/30/34/36/38/40 (WHO 2016 placeholder) · postpartum checks at 7 and 42 days · all five alert sentences.
Every alert stores `details.signOff = "pending"`, so alerts raised before sign-off can be found later.

## Issue found that this work did not change

- **`PATCH /admin/appointment-packages/:id` (live) can silently reset fields.** `updateAppointmentPackageSchema` is `appointmentPackageSchema.partial()`, and Zod 4's `.partial()` re-applies `.default()`s. A body of only `{ amountUsd }` also sets `isActive: true`, `isRecommended: false` and `sortOrder: 0`, and resets `features` defaults if `features` is sent partially. This is harmless if the admin page always sends the full form. Left unchanged (money-adjacent shared code); the maternal package editor uses a default-free schema. Decide whether to fix it separately.

## To run locally

```bash
# test DB (already done by the test run): instant_doctor_test
DATABASE_URL=mysql://root:root@127.0.0.1:8889/instant_doctor_test npm test   # blank the payment keys as in docs/BASELINE.md
# local dev DB, when you're ready (DB_TARGET=local in .env). NOT the :live script:
npm run db:migrate
# then start with the module on:
MATERNAL_ENABLED=true npm run dev     # and PUT /api/v1/admin/maternal/flags { "app": true, "admin": true, ... }
```

Warning: the backend `.env` has `NODE_ENV=production`, `MAIL_DRIVER=smtp`, `STORAGE_DRIVER=r2` and **live Stripe and Paystack keys**. `npm run dev` with it sends real email and uses live payment keys even against the local DB. Use test keys and `MAIL_DRIVER=log` locally.

---

# Phase 2: Mama Cares MVP (chat, plan, included calls)

Owner decisions (2026-12-17): only talking to the doctor is paid (Mama Cares Plus, with a free trial; safety is never paywalled); one mother, one doctor; calls are **included** in the plan, with the doctor's earning per call an admin setting (default 0); payment goes through the existing payments API with a new purpose; the care team replies to chats from the admin dashboard.

## Migration `drizzle/0043_maternal_mvp.sql` (**needs your review before it runs anywhere but local**)

- `maternal_pregnancies`: + nullable `baby_nickname`, `birth_facility`, `emergency_contacts` (json), `conditions` (json), `pregnancy_history`, `birth_prep` (json), `preferences` (json).
- `appointments`: + nullable `maternal_subscription_id` (no FK). Existing rows stay NULL.
- `payments.purpose` ENUM: **`'maternal_subscription'` appended last** (owner-approved; same pattern as 0015 `family_subscription`). Existing values and their order are unchanged.
- New tables: `maternal_symptoms`, `maternal_messages`, `maternal_subscriptions` (one per mother).

## Files that touch shared code (Phase 2)

| File | Change | Effect on live clients |
| --- | --- | --- |
| `src/modules/appointments/appointments.service.ts` | `createAppointment(..., member?)`: optional 5th argument used only by Mama Cares calls (price 0, fixed earning, call taken from the plan inside the same transaction, `maternalSubscriptionId` stored) | Every Instant Doctor caller passes nothing, so booking, holds, HMO and pricing behave exactly as before |
| `src/modules/payments/payments.service.ts` | + `maternal_subscription` member of the request union, a `resolve` case and a `fulfil` case; `findLiveBankTransfer` returns null for it | Existing purposes take the same code paths |
| `src/modules/payments/fulfillment.ts` | + `confirmMaternalSubscription`; the settle-earning check also accepts `appointment.maternalSubscriptionId` | Instant Doctor appointments unchanged (the new field is NULL for them) |
| `src/realtime/gateway.ts` | + `'maternal:message'` event type | New event name; existing events unchanged |
| `src/db/schema/appointments.ts`, `payments.ts` | + nullable column; + enum value | Additive |
| `src/lib/admin-access.ts` | `/maternal/plan`: settings manages, maternal views (prices sit with settings) | Maternal routes only |
| `tests/helpers.ts` | + 3 new tables in the truncate list | Tests only |

## New endpoints

Patient: `GET /maternal/subscription`, `POST /maternal/subscription/trial`, `POST /maternal/subscription/cancel`; `GET/POST /maternal/messages`, `POST /maternal/messages/read`; `GET /maternal/slots?date=`; `GET/POST /maternal/appointments` (member calls, Idempotency-Key), `PATCH /maternal/appointments/:id`, `POST /maternal/appointments/:id/cancel`; `GET/POST /maternal/symptoms`; `GET/PUT /maternal/birth-prep`. Payment: the existing `POST /payments` with `{purpose: "maternal_subscription", provider}`, then `/payments/:reference/verify` or the webhook.
Doctor: `GET/POST /maternal/doctor/patients/:id/messages` (her assigned doctor only).
Admin: `GET/PUT /admin/maternal/plan` (PUT merges a partial change into the saved settings), `GET /admin/maternal/subscriptions`, `POST /admin/maternal/subscriptions/grant`, `GET /admin/maternal/conversations`, `GET/POST /admin/maternal/conversations/:pregnancyId/messages`.
`POST /maternal/appointments` now books an included call; the Phase 1 paid maternal booking was removed before release (no client used it).

## Doctor availability (Mama Cares code only)

- Assignment (`maternal.assignment.ts`) now prefers doctors open for booking (`doctor_profiles.is_available`), falling back to any doctor only when none is open. Before, a mother could be given a doctor whose bookings Instant Doctor refuses with `DOCTOR_UNAVAILABLE`.
- `GET /maternal/slots` adds `doctorAvailable` (additive field). When her doctor is closed it returns no times, instead of times that fail at booking.
- Mothers already assigned to a closed doctor are not moved automatically: reassign them with `PATCH /admin/maternal/patients/:id` (`assignedDoctorId`; no admin screen for this yet), or reopen the doctor.

## Doctor app support (Mama Cares code only)

- `GET /maternal/doctor/patients` adds `waiting` (her unanswered messages) and `lastMessageAt` (additive fields).
- New `GET /maternal/doctor/patients/:id`: one of the doctor's own mothers, with readings, alerts (no admin notes), diary, check-ups with her visit notes, and their calls. Her name only, like the rest of the doctor app (no phone or email). 404 for any other doctor.
- Doctors see alerts but do not acknowledge or resolve them: the alert table records admins only, and adding doctors would need a migration. The care team keeps acting on alerts in admin.

## Before release

1. Review 0042 and 0043.
2. Create a call type in admin → Mama Cares settings (`programme = 'maternal'`). Without one, booking answers 422 `NO_CALL_TYPE`.
3. Set the plan price, trial and call hours. The defaults (₦15,000 / $10, 7-day trial, Mon–Sat 09:00–17:00 Lagos) are placeholders.
4. Create a blog category with slug `pregnancy`: the app's articles come from it.
5. The doctor app has no Mama Cares chat screen yet. Doctors can use `/maternal/doctor/patients/:id/messages`; until then the care team replies from the admin.


---

# CHANGES: in-app assistant (Instant Doctor and Mama Cares)

Working tree only; nothing committed. Everything is **dark by default**: `ASSISTANT_ENABLED` is unset (false) and `ASSISTANT_PROVIDER=none`, so no route answers except `GET /assistant/config`, consent and data deletion, and no model is ever called.

## Result against the baseline (recorded before any assistant change)

| Check | Baseline | Now |
| --- | --- | --- |
| typecheck | pass | pass |
| lint | pass | pass |
| tests | 381 / 382 (eprescriptions "covers prescribed lines only" fails, time-of-day dependent) | 516 / 518: the same eprescriptions test, plus `pharmacy-pos` "fails the request… when the database errors" timing out at 44s under full-suite load. It passes alone, as does `hmo-portal`, which timed out once the same way. +136 assistant tests (109 classifier cases, 25 integration, 2 contract). |

## Migration `drizzle/0044_assistant.sql` (**needs your review before it runs anywhere but local**)

Nine new tables, prefixed `assistant_`: conversations, messages, handoffs, feedback_reports, consent_flags, outreach_events, sales_events, knowledge_articles, token_usage. No existing table or column is touched. Applied only to `instant_doctor_test`. Two foreign keys have hand-written names because MySQL caps identifiers at 64 characters.

## Files that touch shared code (each change is additive)

| File | Change |
| --- | --- |
| `src/routes.ts` | mounts `/admin/assistant` and `/assistant` (new prefixes only) |
| `src/config/env.ts`, `.env.example` | `ASSISTANT_*` settings, all with safe defaults |
| `src/lib/admin-access.ts` | new `assistant` area (operations and support: manage); `/admin/me` permissions gain an `assistant` key |
| `src/realtime/gateway.ts` | new event `assistant:message`; existing events unchanged |
| `src/server.ts` | a 15-minute assistant job (transcript retention; outreach and offer reconciliation only when enabled), cleared on shutdown |
| `src/db/schema/index.ts` | exports the assistant schema |
| `src/docs/openapi.ts` | 36 operations, 2 tags |
| `tests/helpers.ts`, `tests/integration/contracts.test.ts` | assistant tables in the reset list; "dark by default" and "admin permissions unchanged" contracts |
| `package.json`, `package-lock.json` | `@anthropic-ai/sdk` (lockfile written with npm 10, as CI expects) |

Payments, webhooks, wallet, payouts, chat and video code are untouched. Offers link to the existing purchase screens; a purchase is counted only from a `succeeded` payment row.

## Turning it on locally

```
ASSISTANT_ENABLED=true
ASSISTANT_PROVIDER=anthropic
ASSISTANT_MODEL=claude-haiku-5-5
ASSISTANT_API_KEY=<test key>
ASSISTANT_PRICE_INPUT_PER_MTOK_USD=0.10
ASSISTANT_PRICE_OUTPUT_PER_MTOK_USD=0.50
```
Then switch parts on in the admin (Assistant → Switches) or `PUT /admin/assistant/flags`. Without a provider the assistant still answers from rules and published help articles, then offers the feedback form and a person.

## Waiting on the owner

- Sales offer copy in `src/modules/assistant/assistant.sales.ts` (`OFFER_COPY`) is a draft.
- Who staffs handoffs, and in what hours.
- Help articles are reviewed by admin@instantdoctor.co for now (the owner's decision, 2026-12-18). The publish step records that as the reviewer.

## Product help articles

`src/modules/assistant/assistant.articles.ts` holds 64 help articles: 35 for Mama Cares (`mc-…`) and 29 for the Instant Doctor patient app (`id-…`). Each was written from the apps' own screens and labels. They cover app how-to only, with no health advice and no prices. Each one passes the same clinical check the admin runs.

Load them with `scripts/seed-assistant-articles.ts`:
```
DB_TARGET=local tsx --env-file=.env scripts/seed-assistant-articles.ts            # adds missing articles as drafts
DB_TARGET=local tsx --env-file=.env scripts/seed-assistant-articles.ts --overwrite # also replaces changed ones (new version, back to draft)
DB_TARGET=local tsx --env-file=.env scripts/seed-assistant-articles.ts --publish "Reviewer Name"
```
The script refuses the live database unless you pass `--confirm-live`. On live, load them as drafts, then review and publish each one in the admin (Assistant → Articles).

On the local `instant_doctor` database they are published with admin@instantdoctor.co as the reviewer. On live, that reviewer still needs to read each draft before publishing it:
```
DB_TARGET=local tsx --env-file=.env scripts/seed-assistant-articles.ts --publish "admin@instantdoctor.co"
```

Other changes:
- **Search fix** in `assistant.knowledge.ts`: stop words are now removed before plurals are trimmed. Before, "does" became "doe" and "this" became "thi", and both were scored.
- **Answer cache** in `assistant.engine.ts`: a remembered model answer is dropped when the published articles change. Before, an old "couldn't find it" answer could last 24 hours.
- **New navigation topic** in `assistant.navigation.ts`: Mama Cares "After birth" (Pregnancy tab → After birth).
- **Tests**: `tests/integration/assistant-articles.test.ts` checks every article (valid, no health advice, no prices), checks that 41 real questions find the right article, and checks the cache fix. Two postnatal questions were added to `tests/assistant/classifier-cases.json`.

## Quiet hours follow each person's own clock (no more Lagos time)

- **Migration `drizzle/0045_assistant_time_zone.sql`** (**needs your review before it runs anywhere but local**). It adds one nullable column, `time_zone`, to `assistant_conversations`, the table that 0044 adds. Applied to local `instant_doctor` and `instant_doctor_test` only.
- **Where the time zone comes from:** apps send their IANA zone in `X-Timezone`. The patient app already did; Mama Cares now does too. The assistant keeps it on the person's conversations.
- **Quiet hours** (20:00–08:00) and the **daily message limit** use that zone.
  - In the app, when the zone is unknown, the greeting may still show, because the person is using the app at that moment.
  - **Pushes only go to people whose zone is known.** The job runs every 15 minutes, so each person is reached during their own daytime.
- **Code:** `assistant.budget.ts` (`clockIn`, `startOfDayIn`, `assistantTimeZone`, which replace the Lagos helpers), `assistant.outreach.ts`, `assistant.engine.ts`, `assistant.routes.ts`.
- **Tests:** outreach cases in `tests/assistant/classifier-cases.json` for Lagos, New York, London, Tokyo, Sydney and an unknown zone.

## Test tool: send the Mama Cares check-in now

- **What it does:** `POST /admin/assistant/test/check-in {email}` sends the check-in to one patient account straight away, skipping the timing rules.
- **Admin:** Assistant → Switches → "Try it in the app".
- **Safety:** it only works with `ASSISTANT_TEST_TOOLS=true` (new, off by default), and never when the database target is live. The Mama Cares assistant switch must also be on.

## Shared files touched by this change

**Backend:**
- `src/config/env.ts`: new `ASSISTANT_TEST_TOOLS`, and a comment change.
- `.env.example`: `ASSISTANT_TEST_TOOLS=false`.
- `src/docs/openapi.ts`: the new route, plus the X-Timezone notes.
- `drizzle/meta/_journal.json`: the 0045 entry.

**Mama Cares:**
- `lib/core/network/api_client.dart`: sends `X-Timezone` on every request. The existing maternal booking route also reads this header.
- `pubspec.yaml`: adds `flutter_timezone ^4.1.1`, the same version as the patient app.

**Admin:**
- `lib/admin-api.ts` and `components/admin/assistant/settings.tsx`.

## Chat buttons are used once

- **Feedback from a chat button** (`POST /assistant/feedback`, with the new optional `conversationId`):
  - The answer is written into that chat as her own message, followed by a thank-you, so the assistant and the team see it in context.
  - The "Tell us what's hard" button is removed from the chat.
  - A repeat submission (a double tap, or an old screen) is saved only once; the response has `duplicate: true`.
  - The one-time Mama Cares check-in answer is kept once per person.
  - The response also gains `duplicate` and `messages`, which existing callers ignore.
- **"Talk to a person"**: the button is removed once it has been used. Later replies don't offer it again while the person is waiting.
- **Both apps:**
  - pass the conversation id with feedback sent from the chat;
  - reload the chat after the form is sent;
  - ignore a second tap while a button is working;
  - no longer show "Automated assistant:" twice;
  - Mama Cares quick chips read "Your profile", "Tools" and so on, instead of "Where is tools?".

## Push notifications for assistant messages

- **When a push is sent:** when a message arrives that the person isn't waiting for in the chat, which means a reply from the team or the Mama Cares check-in. The title is "Mama Cares team", "Instant Doctor team" or "… assistant (automated)", and the body is the first 140 characters of the message. Tapping it opens App help. Answers to the person's own questions get no push.
- **Instant Doctor:** uses the existing `users.fcm_token`, unchanged. Staff replies already pushed; they now show the message text instead of "Our team replied to your message."
- **Mama Cares:**
  - **Token storage:** migration `drizzle/0046_assistant_push_tokens.sql` (**needs your review before it runs anywhere but local**) adds a new table, `app_push_tokens`. Mama Cares never writes `users.fcm_token`, so it can't take over the live app's appointment, order and payment pushes. Applied to local `instant_doctor` and `instant_doctor_test` only.
  - **New routes:** `PUT /assistant/push-token` and `DELETE /assistant/push-token` (on sign-out).
- **Code:** `src/modules/assistant/assistant.push.ts`, plus hooks in `assistant.admin.ts` (staff reply) and `assistant.outreach.ts` (test check-in).
- **Tests:** `tests/integration/assistant-push.test.ts`.
- **Mama Cares app:**
  - `firebase_messaging ^17.2.0`, which needs `firebase_core 5`. It uses the classic FCM token, which the backend sends to.
  - New `lib/features/assistant/assistant_push.dart`.
  - Shared files touched: `lib/app/app_shell.dart` (one watch), `lib/features/auth/presentation/providers/session_provider.dart` (forgets the token on sign-out), and `lib/core/network/api_client.dart` (`delete` takes an optional body).
  - iOS: `Runner/Runner.entitlements` (`aps-environment`), `CODE_SIGN_ENTITLEMENTS` in the Runner target, and `UIBackgroundModes` → `remote-notification` in Info.plist.
- **Owner, for iOS:** upload an APNs key in the Firebase console (Project settings → Cloud Messaging) for `com.mamascare.app`, and turn on the Push Notifications capability for that App ID in your Apple developer account. Android needs nothing more.

## Assistant: team emails

The support team gets an email when a person is needed. Handovers, emergencies and messages while waiting go to `ASSISTANT_HANDOFF_EMAIL` (new setting, default `contact@instantdoctor.co`); feedback and the spend cap go to `ASSISTANT_TEAM_EMAIL` (new setting, default `no-reply@instantdoctor.co`). Emails are sent in the background, never slow or fail the chat, and contain no message text or health details: only the app, the person's name and email, the reason, and a link to the chat in the admin.

| When | Subject |
| --- | --- |
| Someone asks for a person (chat or button), or the assistant can't resolve it | `[Mama Cares help] Someone asked for a person` / `The assistant needs a person` |
| Complaint or distress | `[Urgent] [… help] …` |
| Emergency message | `[Urgent] [… help] Emergency message` |
| She writes again while waiting for the team | `New message while waiting for the team`, at most once per chat every 30 minutes |
| Feedback, survey or check-in answer | `[… feedback] <answers>`, with her comment and whether she may be contacted |
| Monthly model spend cap reached | `[Assistant] Monthly spend cap reached`, once a month |

A repeat request on a chat that already has an open request, and a repeat feedback tap, send nothing.

- New: `src/modules/assistant/assistant.notify.ts`, `tests/integration/assistant-email.test.ts`.
- Wired in: `assistant.service.ts` (`requestHandoff` when a request is created, `submitFeedback` when not a duplicate), `assistant.engine.ts` (emergency, message while in handoff), `assistant.budget.ts` (`spendCapReached`).
- Shared files touched: `src/integrations/mailer.ts` (new `opsAssistantAlert`, category `ops-assistant`), `src/integrations/mail/templates.ts` (new `opsAssistantAlert` template), `src/config/env.ts` and `.env.example` (`ASSISTANT_HANDOFF_EMAIL`, `ASSISTANT_TEAM_EMAIL`). Existing emails are unchanged.
- Admin: the inbox opens the linked chat from `/assistant?c=<conversationId>` (`components/admin/assistant/inbox.tsx`).
- No database or API changes.

## Assistant: "typing…" both ways

- **The user typing, seen by the team:** the apps send `POST /assistant/conversations/:id/typing` (`{typing: true}` at most every 3 seconds while typing, `{typing: false}` when the field empties or the screen closes). The admin's open chat polls `GET /admin/assistant/conversations/:id/live` every 2.5 seconds and shows "<name> is typing…". It also reloads the chat as soon as `lastMessageAt` changes, so new messages appear within seconds instead of 15.
- **The team typing, seen by the user:** typing in the admin reply box sends `POST /admin/assistant/conversations/:id/typing`, which emits the new socket event `assistant:typing` (`{conversationId, app, from: 'staff', typing, expiresInMs}`) to the user. Both apps show "Mama Cares team is typing…" / "Instant Doctor team is typing…", cleared by the team's message or after 6 seconds.
- Kept in memory only: no table, no column. A signal expires after 6 seconds unless repeated. With more than one server process, a user's typing is only seen through the process that received it (worst case: no "typing…").
- Permissions: the user only for their own chat (404 otherwise); staff typing needs assistant `manage`, `/live` needs `view`.
- New: `src/modules/assistant/assistant.typing.ts`, `tests/integration/assistant-typing.test.ts`.
- Shared files touched: `src/realtime/gateway.ts` (one new entry in the `RealtimeEvents` type only, no runtime change), `src/docs/openapi.ts`.
- Admin: `lib/admin-api.ts`, `components/admin/assistant/inbox.tsx`, `app/globals.css` (typing style).
- Mama Cares: `assistant_screen.dart`, `assistant_api.dart`, `core/realtime/realtime_client.dart` (listens to `assistant:typing`).
- Patient app: `assistant_screen.dart`, `assistant_api.dart`, and the shared `core/realtime/realtime_client.dart` (two event names added to its list: `assistant:message`, `assistant:typing`; chat and call handling unchanged). The assistant screen now also reloads at once on `assistant:message` instead of waiting for the 20-second poll.

## Assistant: test tool for outreach and offers

The admin "Try it in the app" panel (Assistant → Switches) now sends any proactive message to one account now, not only the Mama Cares check-in:

- Mama Cares check-in; Mama Cares Plus offer.
- Instant Doctor outreach greeting (in the chat, plus the same push the outreach job sends when the account has a push token).
- Instant Doctor Family Care offer; consultation offer.

It skips the timing and consent rules and works with Outreach or Offers switched off. Each result lists, in plain words, what would normally stop that message right now: a switch is off, no marketing consent, an offer in the last 7 days, an open support problem, "Not now" in the last 30 days, already subscribed, already booked, quiet hours, no push token, unknown time zone, joined less than a day ago, and so on. Offers use the real price, are recorded as shown so their button works as in real use, and never push (as in real use).

- New route `POST /admin/assistant/test/send {email, kind, offer?}` (same guard as before: `ASSISTANT_TEST_TOOLS=true` and never the live database, else 404; 409 `ASSISTANT_OFF` / `NO_PRICE`). `POST /admin/assistant/test/check-in` still works and now returns the same extra fields.
- New: `src/modules/assistant/assistant.testtools.ts`, `tests/integration/assistant-testtools.test.ts`.
- Changed: `assistant.sales.ts` (`offerBlockers`, `testOffer`, `offerKeysFor`; `currentOffer` unchanged), `assistant.outreach.ts` (`sendTestGreeting`, `greetingBlockers`, `checkInBlockers`, the push text moved to `OUTREACH_PUSH`; the job's behaviour unchanged), `assistant.push.ts` (`pushAssistantMessage` returns whether it pushed), `assistant.routes.ts`, `src/docs/openapi.ts`.
- Admin: `lib/admin-api.ts` (`sendAssistantTest`), `components/admin/assistant/settings.tsx`.
- Test sends are recorded like real ones (outreach and "shown" events), so they appear in the dashboard numbers of the local database.

# CHANGES: Mama Cares community

Topic groups with votes, threaded replies, team threads, polls, milestones and doctor Q&A nights, plus moderation. Off by default: with no `community_flags` row `GET /community/config` answers `{"community": false}`, the public `GET /community/policy` still answers (for the website link), every other `/community` route answers 404, the Mama Cares tab is hidden, and the sweep does nothing.

## Result against the baseline (recorded before any community change)

| Repo | Before | After |
| --- | --- | --- |
| Backend | 610 tests pass, lint clean | 649 pass (39 new), lint clean |
| Mama Cares | 37 tests pass, analyze clean | 47 pass (10 new), analyze clean |
| Admin | typecheck clean, lint 8 problems; build not recorded before | typecheck clean, the same 8, build passes |
| Patient app | 140 tests pass | 140 pass, no files changed |

One existing test was edited, with the owner's approval: `tests/integration/contracts.test.ts`, "admin roles keep every permission…". `GET /admin/me` now also returns `community: "manage"` for admin, operations, clinical and support, and the test ignores that key as it already ignores `assistant`.

## Posts have no title

A member's post is only its text: `POST /community/groups/:id/posts` and `PATCH /community/posts/:id` take `{ body }` and refuse a title. `title` stays in the responses and is empty for these posts; polls, milestones, team threads and doctor sessions still have one. The column is unchanged, so no migration.

## Keeping her place in a feed

`GET /community/feed` and `GET /community/groups/:id/posts` take two optional settings: `from=<postId>` (that post and older ones, newest first) and `after=<postId>` (newer ones, oldest first). The Mama Cares app uses them to open where she stopped and to count new posts. Without them nothing changes.

## Migration `drizzle/0047_community.sql` (**needs your review before it runs anywhere but local**)

26 new `community_*` tables. No existing table or column changes. Applied to the local `instant_doctor` and `instant_doctor_test` databases only.

## Files that touch shared code (each change is additive)

- `src/routes.ts`: mounts `/community` and `/admin/community`.
- `src/server.ts`: a community sweep every 5 minutes (session reminders, retention).
- `src/lib/admin-access.ts`: the `community` area.
- `src/config/env.ts`, `.env.example`: `COMMUNITY_*` settings, all optional.
- `src/integrations/mailer.ts`, `src/integrations/mail/templates.ts`: one new team email.
- `src/db/schema/index.ts`, `drizzle/meta/_journal.json`, `src/docs/openapi.ts`, `tests/helpers.ts`.
- Admin: `lib/admin-api.ts` (functions added), `lib/admin-access.ts`, `components/admin/data.ts`, `components/admin/team-page.tsx`, `app/globals.css`. New: `app/(admin)/community/`, `components/admin/community/`.
- Mama Cares: `tab_navigation.dart`, `app_shell.dart`, `assistant_push.dart` (passes community pushes on). New: `lib/features/community/`.

Chat, video, payments, wallet and payouts are not touched or used.

## Switches

`app_settings.community_flags`: `community`, `community_posting`, `community_doctor_sessions`, `community_kill_switch`. Read from the database on every request, never cached. Any moderator can turn the kill switch on; only a lead can turn it off. It also stops staff and doctors. Reading, reporting, deleting and moderating keep working.

## Trying it locally

1. Backend `.env`: `COMMUNITY_PHONE_CHECK=off` to post without a phone check (since 19 December 2026 this is the default everywhere, live included, until there is an SMS provider), or `COMMUNITY_SMS_PROVIDER=log` (codes are written to the server log; refused on the live database). Restart the backend.
2. Admin `.env.local`: `NEXT_PUBLIC_COMMUNITY=on`. Restart the admin.
3. Admin → Community switches: turn on Community, Posting and Doctor sessions. Then create a group.
4. A test account must be older than the waiting period (24 hours) to join, post or vote.

## Waiting on the owner

- Values marked OWNER DECISION in `src/modules/community/community.config.ts`.
- Words and phrases in `community.screening-config.ts` (emergency signs and medicine rules need clinical sign-off).
- An SMS provider. Until one is added to `community.phone.ts`, nobody can verify a phone on live, so nobody can post.
- Policy text, legal contact, named moderators and the duty roster.

## Not built

- Images on posts (phase 2 in the brief).
- A doctor-app screen for Q&A. The API is ready; until then moderators post the doctor's own words, labelled as posted by the team.
- The website link to the policy (the website was not in scope). `GET /community/policy` is public for it.
- The assistant pointing people to a group (optional in the brief). It never reads community content.
