# Sync mapping: Mama Cares, admin and landing site against the Instant Doctor backend

Phase 0 audit, 2026-12-17. **Phase 1 (backend) is done in the working tree; see `CHANGES.md` for what was built and every shared-file touch.** The tables below describe the code as it was before Phase 1. Results of the existing checks are in `docs/BASELINE.md`.

**Request and response shapes:** every implemented route already has a Zod-generated OpenAPI entry in
`src/docs/openapi.ts` and `src/docs/components.ts`. `tests/unit/openapi.test.ts` fails if a route is
undocumented, or if a documented one no longer exists. That spec is the authoritative shape record. This file
names the shapes that matter for this project and does not copy the whole spec.

Client legend: **P** = live patient app · **D** = doctor app (live, not in these repos) · **A** = admin ·
**W** = landing site · **HP** = HMO portal client · **PP** = pharmacy portal client · **MC** = Mama Cares (not yet wired).
HP and PP are clients that are not in the five repos either; their routes stay frozen.

---

## 1. Backend modules and endpoints

All routes are under `/api/v1`. Auth: `user` = `authenticate` (JWT with role `user` or `doctor`); `admin` = `authenticateAdmin` plus area rules in `src/lib/admin-access.ts`; `public` = no auth.

| Module (mount) | Endpoints | Auth | Clients |
| --- | --- | --- | --- |
| auth (`/auth`) | `POST check-email, register, register/verify, register/resend, login, google, apple, refresh, logout, password/forgot, password/verify-code, password/reset`; `POST password/change` | public (rate-limited); `password/change` user | P, D, W (`password/reset`) |
| users (`/users`) | `GET/PATCH me`, `PUT me/fcm-token`, `PUT me/presence`, `GET/POST/DELETE me/saved-locations[/:id]`, `GET tags/:tag/availability`, `POST me/referral-program`, `GET/PUT/DELETE me/payout-account`, `GET/POST me/referral`, `GET :id` | user | P, D |
| doctors (`/doctors`) | `GET /` (only `limit`, max 50, available doctors only), `GET least-busy`, `GET :id`, `GET :id/reviews`, `PUT me/certificate` (doctor) | user | P, D |
| appointments (`/appointments`) | `GET packages`, `POST /` (role `user`, Idempotency-Key), `GET /`, `GET open` (doctor), `GET/DELETE :id`, `POST :id/accept` (doctor), `POST :id/status` (doctor), chat `GET/POST :id/messages`, `PATCH/DELETE :id/messages/:mid`, `POST :id/messages/read`, `GET :id/messages/unread-count`, `GET :id/prescriptions`, `POST/PATCH/DELETE :id/prescriptions[/:pid]` (doctor), `GET :id/review`, `POST :id/review` (user) | user / doctor | P, D |
| prescriptions (`/prescriptions`) | `GET /`, `GET :id`, `GET :id/pharmacies`, `POST :id/seen` | user | P |
| payments (`/payments`) | `POST /` (Idempotency-Key), `GET :reference`, `POST :reference/verify`, `POST :reference/transfer-sent` | user | P |
| webhooks (`/webhooks/:provider`, mounted in `app.ts` before the JSON parser) | `POST stripe / paystack / flutterwave` | provider signature | providers |
| subscriptions (`/subscriptions`) | `GET family`, `POST family/trial` | user, role `user` | P |
| wallet (`/wallet`) | `GET /`, `GET transactions`, `POST transfers` (Idempotency-Key) | user | P, D |
| referrals (`/referrals`) | `GET /`, `GET summary` | user | P |
| doctor-earnings (`/doctor-earnings`) | `GET /`, `GET ledger`, `GET/POST payouts`, `POST payouts/:id/cancel`, `GET banks`, `GET/PUT bank-account` | doctor | D |
| lab-results (`/lab-results`) | `GET price`, `POST /` (Idempotency-Key), `GET /`, `POST :id/opened`, `DELETE :id` | user | P |
| medications (`/medications`) | `GET/POST /`, `GET/PATCH/DELETE :id`, `PUT :id/doses` | user | P |
| care-plans (`/care-plans`) | `GET/POST /`, `GET/PATCH/DELETE :id`, `POST :id/readings`, `PATCH/DELETE :id/readings/:rid` | user | P |
| family (`/family-profiles`) | `GET /`, `GET overview`, `POST /`, `GET/PATCH/DELETE :id` | user | P |
| care-summary (`/care-summary`, `/care-summaries`) | `GET /`, `GET/POST shares`, `DELETE shares/:id`; public `GET /care-summaries/:token` (HTML or JSON) | user; public | P, W (`/care/[token]`) |
| health-tips (`/health-tips`) | `GET categories`, `GET /`, `GET :id`, `GET :id/related`, `POST :id/like` | user | P |
| blog (`/blog`) | `GET posts`, `GET posts/:slug`, `POST posts/:slug/view`, `POST views/engagement`, `GET categories[/:slug]`, `GET authors/:slug`, `GET tags`, `GET sitemap` | public (cached) | W |
| notifications (`/notifications`) | `GET /`, `GET unread-count`, `POST read-all` | user | P, D |
| anonymous (`/anonymous-questions`) | `GET/POST /`, `DELETE :id` | user | P |
| reports (`/reports`) | `POST/GET /`, `GET/POST :id/messages`, `DELETE :id` | user | P |
| waitlist (`/waitlist`) | `POST /` `{address, latitude, longitude}`, `GET status?latitude&longitude` → `{joined}` | user | P (pharmacy delivery "notify me") |
| download-clicks (`/download-clicks`) | `POST /` beacon (text/plain JSON), always 200 `{counted}` | public | W |
| files (`/uploads`, `/files`) | `POST uploads`, `POST uploads/presign`, `POST uploads/:id/complete`, `GET files/:id` | user | P, D |
| settings (`/`) | `GET settings`, `GET currencies` (public), `GET video-call/credentials` (user) | mixed | P, D |
| pharmacy (`/`) | `GET pharmacies[/:id][/reviews][/products]`, `GET products/categories`, `GET products/:id`, `POST orders/quote`, `POST orders/checkout` (Idempotency-Key), `GET orders[/:id]`, `POST orders/:id/confirm-delivery, review, issues` | user | P |
| hmo (`/hmo`) | `GET partners`, `GET/DELETE me`, `POST link`, `GET/POST authorizations`, `POST authorizations/:id/cancel` | user | P |
| doctor-applications (`/doctor-applications`) | `POST documents`, `POST /` | public (rate-limited) | W |
| hmo-applications, pharmacy-applications | `POST /` | public | W |
| hmo-portal (`/hmo-portal`) | 25 routes: auth, dashboard, plans, enrollees, claims, invoices, authorizations, capitation, team | HMO user | HP |
| pharmacy-portal (`/pharmacy-portal`) | 56 routes: auth, staff, inventory, POS, purchase orders, marketplace, prescriptions | pharmacy user | PP |
| admin (`/admin`, plus `/admin/blog`, `/admin/mail`, `/admin/hmos`, `/admin/hmo-link-requests`, `/admin/hmo-applications`, `/admin/pharmacy-applications`, `/admin/doctor-applications`, `/admin/download-clicks`) | See §6 | admin + area | A |

### Shapes the brief asked about

| Area | Shape (from `src/docs/components.ts`) |
| --- | --- |
| **Payment** | `POST /payments {purpose, referenceId, provider, method?}` → `PaymentInitialized {payment, clientAction}`. `Payment` = `{id, reference, purpose, purposeRefId, provider, method, status, baseAmount, surcharge, amount, currency, failureReason, paidAt, bankTransfer, createdAt}`. `purpose` ∈ `appointment, order_checkout, lab_result, wallet_topup, family_subscription` (**MySQL ENUM**). The client never marks anything paid: verify or webhook settles it once. |
| **Subscription** | Only Family Care exists. `GET /subscriptions/family` → `{subscription: null \| {id, status, trialEndsAt, currentPeriodEnd, consultationCreditsTotal, consultationCreditsRemaining, price, canManageFamily}, price: {amount, currency}}`. Price is hard-coded in `subscriptions.service.ts` (NGN 5,000 / USD 10, 7-day trial). There is no generic plan catalogue. |
| **Blog** | `GET /blog/posts` → `BlogPostPage {items: BlogPostSummary[], total, page, limit, pages}`. `BlogPostSummary` = `{slug, title, excerpt, image, imageAlt, tags, featured, readingMinutes, views, publishedAt, updatedAt, category, author}`. `GET /blog/posts/:slug` adds `description, metaTitle, metaDescription, focusKeyword, canonicalUrl, noindex, reviewedAt, reviewer, related, previous, next`. |
| **Care summary** | `CareSummary` includes `carePlans[]` with `{name, kind, notes, nextReviewAt, count, averageSystolic, averageDiastolic, averageGlucose, trend, recentReadings[]}`, plus `labResults`, `generatedAt` and `profileId`. **Anything written to `care_plans` or `vital_readings` appears in the shared care-summary link.** |
| **Download click** | Beacon `{clickId, store: android\|ios, utmSource?, utmMedium?, utmId?, utmCampaign?, referrer?, page?}` → `{counted}`. Rows have `store` (ENUM android/ios), `source`, `medium`, `campaign`, `campaignId`, `referrer`, `page`, device, os and geo. There is no "which app" column; `page` is the only way to tell apps apart today. |
| **Waitlist** | `WaitlistEntry {id, userId, address, latitude, longitude}`. Authenticated, location-based, pharmacy delivery only. **No public or marketing waitlist exists anywhere.** |

### Doctor specialty

`doctor_profiles.specialization` is a **free-text `varchar(128)`**, nullable. It is returned by `GET /doctors`, `GET /doctors/:id` (`users.serializer.ts:74`) and `GET /admin/doctors`. Admin search (`?search=`) already matches it with `LIKE` (`admin.service.ts:451`). There is no controlled list, so "Obstetrics & Gynaecology" may be stored in many spellings. The public `GET /doctors` has **no filter**: only `limit` (max 50), available doctors only.

---

## 2. Doctor-only logic (list only; must not change; maternal module reuses as-is)

| File:line | Check |
| --- | --- |
| `src/db/schema/users.ts:14` | `USER_ROLES = ['user', 'doctor']`: the only two app roles |
| `src/lib/tokens.ts:31` | Access token valid only for role `user` or `doctor` |
| `src/middleware/authenticate.ts` | `requireRole(...)` |
| `modules/appointments/appointments.routes.ts:23,41,55,59,102,107,112,121` | `POST /` user only; `GET open`, `accept`, `status`, prescriptions create/update/delete doctor only; review user only |
| `modules/appointments/appointments.service.ts:214,406` | Booking or assignment target must be `role = doctor` |
| `modules/appointments/appointments.service.ts:589,608,638,640,716,761` | Doctor-vs-patient serialization and open-request visibility |
| `modules/doctor-payouts/doctor-payouts.routes.ts:9`, `.ledger.ts:25`, `.service.ts:586` | Earnings and payouts doctor only |
| `modules/doctors/doctors.routes.ts:18`, `doctors.service.ts:30,43,91,109` | Certificate upload; listings filter `role = doctor` and `is_available` |
| `modules/users/users.service.ts:30,111`, `users.serializer.ts:35` | Earning currency doctor only; profile visibility |
| `modules/files/files.routes.ts:16` | Upload owner kind doctor vs patient |
| `modules/admin/admin.service.ts:186,444,476,524,592,652,816,866`, `overview.service.ts:28` | Admin doctor directory, edits, counts and appointment assignment |
| `modules/mail-center/mail-center.service.ts:34` | Doctor audience for mail |
| `integrations/push.ts:31,39` | Doctor push fan-out for open requests |
| `modules/doctor-applications/doctor-applications.service.ts:269` | Approval creates a `role = doctor` user |

**Clinician roles:** no nurse, midwife or other clinician role exists in any backend, admin, web or patient-app code. The admin staff role `clinical` (`ADMIN_ROLES`) is a back-office role, not a clinician account.
**Exception found:** `mama_cares/test/features/state_test.dart:103-104` uses a fixture with `professionalName: 'Nurse Ada', professionalRole: 'Nurse-Midwife'`. It must be renamed to a doctor in Phase 2 so the "no other clinician role" criterion holds. It is test data only.

---

## 3. Shared code map: every file here is **do not change shape**

| File | Used by | Why it's shared |
| --- | --- | --- |
| `src/routes.ts` | all clients | Route mounting. Additive only: a new `apiRouter.use('/maternal', …)` line that overlaps no prefix. |
| `src/app.ts` | all | Middleware order, webhook raw-body mount, CORS, helmet, `/health` |
| `src/middleware/authenticate.ts`, `authenticate-admin.ts`, `authenticate-hmo.ts`, `authenticate-pharmacy.ts` | P, D, A, HP, PP | Auth contract |
| `src/middleware/idempotency.ts` | P (booking, payments, orders, lab, wallet) | Retry semantics |
| `src/middleware/error-handler.ts`, `src/lib/errors.ts` | all | Error format `{error:{code,message,details}}` |
| `src/lib/tokens.ts` | all | JWT claims, roles, refresh rotation |
| `src/lib/admin-access.ts` | A, mirrored in `instantdoctor_admin/lib/admin-access.ts` | Admin areas. Adding a `maternal` area adds a key to `permissions` in `GET /admin/me`, which is additive. A path with no rule is admin-only by default. |
| `src/db/schema/*.ts`, `src/db/schema/index.ts`, `src/db/columns.ts` | all | Tables and columns |
| `drizzle/*.sql`, `drizzle/meta` | prod deploy | **Applied to live automatically on every push to `main`** |
| `src/integrations/payments/*` (`registry`, `stripe`, `paystack`, `flutterwave`, `transfers`, `types`) | P, PP, webhooks | Money: rule 5 |
| `src/modules/payments/*` (fulfilment, webhooks, verify) | P | Money: rule 5 |
| `src/modules/pricing/*`, `subscriptions/*`, `wallet/*`, `payouts/*`, `doctor-payouts/*` | P, D, A | Money: rule 5 |
| `src/realtime/gateway.ts` | P, D | Socket events: `notification:new`, `appointment:updated`, `message:new`, `message:updated`, `messages:read`, `payment:updated`, `presence:changed`, `call:invite/answer/ice-candidate/end/decline`; client emits `appointment:join/leave` |
| `src/integrations/push.ts` | P, D | FCM payload `data.type` values read by apps |
| `src/integrations/mail/*`, `mailer.ts` | all | Branded templates ("Instant Doctor") |
| `src/integrations/storage.ts`, `modules/files/file-policies.ts` | P, D, A, PP | Adding a purpose is additive |
| `src/modules/settings/settings.service.ts` | P, D | `GET /settings` app doc (`appSettingsSchema` is `.loose()`, so unknown keys pass through) |
| `src/docs/openapi.ts`, `components.ts` | tests | Every new route must be added here, or `openapi.test.ts` fails |
| `src/config/env.ts`, `config/database.ts` | all | Env contract |

### Schema facts that limit "additive only"

These existing columns are **MySQL ENUMs**. Adding a value is an `ALTER TABLE … MODIFY COLUMN` on an existing column, which rule 2 forbids unless the owner approves an exception:

| Column | Values | Why maternal work would want to extend it |
| --- | --- | --- |
| `payments.purpose` | appointment, order_checkout, lab_result, wallet_topup, family_subscription | A Mama Cares subscription payment |
| `notifications.type` | chat, transaction, appointment, medication, call, lab_result | A maternal alert notification. Old app versions may not parse an unknown type. |
| `care_plans.kind` | hypertension, diabetes, general | A "pregnancy" plan, if vitals reuse `vital_readings` |
| `download_clicks.store` | android, ios | (not needed; see §7) |

`vital_readings` has `systolic`, `diastolic`, `glucose` and `note`, and needs a `care_plan_id` (NOT NULL). Its rows feed the patient app's care-plan screens **and** the public care-summary share page.

---

## 4. Live patient app: endpoints and events it depends on (frozen contract)

`GET,POST /appointments` · `GET,DELETE /appointments/:id` · `GET,POST /appointments/:id/messages` · `PATCH,DELETE /appointments/:id/messages/:mid` · `POST /appointments/:id/messages/read` · `GET /appointments/:id/messages/unread-count` · `GET /appointments/:id/prescriptions` · `GET,POST /appointments/:id/review` · `GET /appointments/packages` ·
`POST /auth/{apple,check-email,login,logout,password/forgot,refresh,register,register/resend,register/verify}` ·
`GET,POST /care-plans` · `GET,PATCH,DELETE /care-plans/:id` · `POST /care-plans/:id/readings` · `PATCH,DELETE /care-plans/:id/readings/:rid` ·
`GET /care-summary` · `GET,POST /care-summary/shares` · `DELETE /care-summary/shares/:id` · `GET /currencies` · `GET /doctors` · `GET /doctors/:id[/reviews]` ·
`GET,POST /family-profiles` · `PATCH,DELETE /family-profiles/:id` · `GET /family-profiles/overview` · `GET /health-tips[/categories]` ·
`GET,POST /hmo/authorizations` · `POST /hmo/authorizations/:id/cancel` · `POST /hmo/link` · `GET,DELETE /hmo/me` · `GET /hmo/partners` ·
`GET,POST /lab-results` · `DELETE /lab-results/:id` · `POST /lab-results/:id/opened` · `GET /lab-results/price` ·
`GET,POST /medications` · `DELETE /medications/:id` · `PUT /medications/:id/doses` ·
`GET /orders[/:id]` · `POST /orders/:id/{confirm-delivery,issues,review}` · `POST /orders/{checkout,quote}` ·
`POST /payments` · `POST /payments/:ref/{verify,transfer-sent}` ·
`GET /pharmacies[/:id][/products|/reviews]` · `GET /prescriptions[/:id][/pharmacies]` · `POST /prescriptions/:id/seen` · `GET /products/categories` · `GET /referrals` · `GET /settings` ·
`GET /subscriptions/family` · `POST /subscriptions/family/trial` · `POST /uploads/presign` · `POST /uploads/:id/complete` ·
`GET /users/tags/:tag/availability` · `PUT /users/me/{fcm-token,presence}` · `POST /users/me/referral-program` · `GET,POST,DELETE /users/me/saved-locations` · `GET /video-call/credentials` · `POST /waitlist` · `GET /waitlist/status`.

Socket: emits `appointment:join`, `appointment:leave`, `call:*`; listens to `appointment:updated`, `message:new`, `message:updated`, `messages:read`, `notification:new`, `payment:updated`, `call:*`.
Patient app network deps to reuse in Mama Cares (resolved versions): `dio 5.11.1` (`^5.9.0`), `socket_io_client 3.1.6` (`^3.1.2`), `flutter_secure_storage 9.2.4` (`^9.2.4`). The patient app's `lib/core/network/{api_client,api_exception,idempotency}.dart` and `lib/core/realtime/realtime_client.dart` are the reference implementations.

---

## 5. Mama Cares feature → endpoint(s) → gap

Mama Cares today is a UI prototype: Riverpod, no network dependencies, every repository is a mock (`lib/core/mock/mock_clock.dart`, `mock_latency.dart`). Its features **do not match the brief's list.** It has no `chat`, `video`, `payments`, `family` or `doctors` folders. Chat and booking live in `care_team`, and payments sit inside `subscription`.

| Feature: repository interface (methods) | Mock impl / datasource | Screens using it | Backend endpoint(s) | Gap |
| --- | --- | --- | --- | --- |
| **auth**: `AuthRepository` (`signIn`, `continueWithProvider`, `signOut`); `session_provider.dart` `SessionNotifier` | `mock_auth_repository.dart` / none | `sign_in_screen`, `onboarding_screen`, `splash_screen`, `setup_wizard_screen`, `profile_screen`, `app_gate` | `/auth/login, register, register/verify, register/resend, google, apple, refresh, logout, password/*` | No sign-up or OTP-verify method in the interface; it has to be added. **Decision D4:** Mama Cares accounts share the `users` table, so they can also sign in to Instant Doctor, and the emails say "Instant Doctor". |
| **profile**: `ProfileRepository` (`getProfile`, `saveProfile`, `getFacilities`) | `mock_profile_repository.dart` / `profile_mock_datasource.dart` | `profile_screen`, `profile_detail_screens`, `setup_wizard_screen`, `home_screen`, `baby_week_screen`, `care_plan_screen`, `postpartum_preview_screen`, `contraction_timer_screen`, `urgent_care_screen` | `GET/PATCH /users/me` (name, phone, country, DOB, blood group…) | `MotherProfile` pregnancy fields (due date, LMP, gestation, parity) → **new maternal pregnancy profile**. `getFacilities` (care facilities) → **no backend**. |
| **care_team**: `CareTeamRepository` (`getObstetricians`, `getConversations`, `getMessages`, `send`, `awaitReply`, `getSlots`, `matchObstetrician`) | `mock_care_team_repository.dart` / `care_team_mock_datasource.dart` | `care_team_screen`, `chat_screen`, `booking_screen`, `booking_confirmation_screen`, `red_flag_assessment_screen`, `urgent_care_screen`, `manage_subscription_screen`, `profile_screen` (`myDoctorProvider`) | `GET /doctors`, `GET /doctors/:id`, `GET /appointments/:id/messages`, `POST …/messages`, socket `message:new` | `getObstetricians`: `GET /doctors` has no specialty filter, so it has to filter client-side on free-text `specialization`, or use a new maternal endpoint. `getSlots`: **no slot-availability endpoint** (the server checks `working_hours` only at booking). `matchObstetrician`: only `GET /doctors/least-busy` (any specialty). Conversations: backend chat is **per appointment**, with no standing doctor conversation. `awaitReply` is mock-only. "My doctor" (continuity) has **no backend concept**. |
| **appointments**: `AppointmentsRepository` (`getAppointments`, `book`, `reschedule`, `cancel`, `addToCalendar`) | `mock_appointments_repository.dart` / `appointments_mock_datasource.dart` | `appointment_detail_screen`, `booking_screen`, `booking_confirmation_screen` | `GET /appointments/packages`, `POST /appointments` (+ Idempotency-Key), `GET /appointments`, `GET /appointments/:id`, `DELETE /appointments/:id`, then `POST /payments` + `/verify` | **No reschedule endpoint.** Mock data mixes doctor consultations with external clinic visits (ANC visits, scans, GTT, "Your clinic"). Those are antenatal schedule items → **new maternal antenatal schedule**, not appointments. `addToCalendar` is device-local. |
| **records**: `RecordsRepository` (`getVitals`, `addVital`, `getSymptoms`, `addSymptom`, `getLabResults`, `uploadLabResult`, `getPrescriptions`, `updatePrescription`, `getDocuments`) | `mock_records_repository.dart` / `records_mock_datasource.dart` | `records_screen`, `lab_result_detail_screen` | Lab results `GET/POST /lab-results` (paid interpretation flow); prescriptions `GET /prescriptions`; uploads `/uploads` | Vitals (BP, weight, glucose) → **decision D3** (new maternal table vs `vital_readings`). Symptoms → **no backend**. `uploadLabResult` here is "store my result"; the backend's lab-results flow is a **paid** interpretation request, which is a different meaning. `updatePrescription` (mark taken?) → no matching endpoint (medications have doses). Documents → no list endpoint. |
| **home**: `HomeRepository` (`todaysCare`, `babyDevelopment`, `dailyTip`, `articles`, `notifications`) | `mock_home_repository.dart` / `home_mock_datasource.dart` | `home_screen`, `baby_week_screen`, `article_screen` | `GET /notifications`; `GET /health-tips` (auth) or public `GET /blog/posts?category=` | Baby-development-by-week and daily tips → **no backend content** (needs maternal content endpoints plus clinically signed-off content). `todaysCare` is derived from the schedule, care plan and meds. |
| **care_plan**: `CarePlanRepository` (`getCarePlan`, `setCompleted`) | `mock_care_plan_repository.dart` / `care_plan_mock_datasource.dart` | `care_plan_screen` | (`/care-plans` exists but means chronic-condition plans with vital readings) | Pregnancy task plan → **new maternal endpoints**. Do not reuse `/care-plans`, because the meanings differ and the data would show in the patient app and care summary. |
| **birth_prep**: `BirthPrepRepository` (`getPlan`, `setItem`) | `mock_birth_prep_repository.dart` / `birth_prep_mock_datasource.dart` | `birth_prep_screen`, `care_plan_screen` | none | **No backend.** Could stay device-local in v1, or go into a maternal checklist table. |
| **tools**: `ToolsRepository` (`kickHistory`, `saveKickSession`); contraction timer has no repository | `mock_tools_repository.dart` / none | `kick_counter_screen`, `contraction_timer_screen` | none | Fetal movement counts → **new maternal fetal-movement table** (brief Phase 1). Contraction timer stays local. |
| **safety**: `SafetyRepository` (`redFlags`, `alertCareTeam`) | `mock_safety_repository.dart` / none | `red_flag_assessment_screen`, `urgent_care_screen` | none | Red-flag list is clinical content (**pending sign-off**). `alertCareTeam` → **new maternal alert endpoint**; needs D5 (who receives it) and the launch-requirement answers. |
| **subscription**: `SubscriptionRepository` (`features`, `paymentMethods`, `current`, `startTrial`, `cancel`, `assignDoctor`, `endNow`, `resume`) | `mock_subscription_repository.dart` / none | `subscription_screen`, `paywall_screen`, `plus_welcome_screen`, `manage_subscription_screen` | Only Family Care: `GET /subscriptions/family`, `POST /subscriptions/family/trial`, `POST /payments {purpose: family_subscription}` | **No Mama Cares plan, price, trial, cancel or resume, and no assigned doctor in the backend.** A new payment purpose collides with the ENUM (see §3) and with rule 5 (fulfilment lives in `modules/payments`). → **Decision D1.** |
| **postpartum** (no repository; `postpartum_providers.dart`) | none | `postpartum_preview_screen` | none | Postpartum profile and 1-week / 6-week checks → **new maternal endpoints** (brief Phase 1). |
| **onboarding** (no repository; `setup_wizard_provider.dart`) | none | `onboarding_screen`, `setup_wizard_screen`, `splash_screen` | `/auth/register*`, `PATCH /users/me`, maternal profile | Writes the pregnancy profile → maternal endpoint. |

**Clinical values already hard-coded in Mama Cares** (all go to one config file marked `PENDING CLINICAL SIGN-OFF` in Phase 2):
- `lib/features/records/domain/entities/vital_reading.dart:46-56`: BP high ≥140/≥90, watch ≥130/≥85; glucose high >7.8, fasting watch >5.1 mmol/L.
- `lib/features/records/presentation/widgets/vitals_section.dart:98,153`: chart lines "140 alert" and "5.1 fasting".
- `lib/features/tools/presentation/screens/kick_counter_screen.dart`: "time to 10 movements" framing.
- `lib/features/safety/data/repositories/mock_safety_repository.dart`: red-flag symptom list (bleeding, headache, abdominal pain, blurred vision, swelling, reduced movement, fever, fluid leak, breathing, …).
- Mock datasources include sample lab ranges (e.g. OGTT "< 10.0"), which are fixture text.

`lib/shared/widgets/mock_call_screen.dart` is a mock video call UI. Real video must use `GET /video-call/credentials` and the existing `call:*` socket events, as the patient app does.

---

## 6. Admin page → endpoint(s) → gap

Notes: `lib/admin-api.ts` is a **generic** wrapper (`adminRequest(path)`, `uploadFile`, login, refresh and logout). The endpoint paths are written inline in `components/admin/*.tsx`, not as named functions. Tokens are kept in **`localStorage`** (`instantdoctor_admin_token`, `instantdoctor_admin_refresh_token`), with single-flight refresh on 401 and one retry. **Cold-start handling:** GET and HEAD only retry on 502/503/504 or network error, with backoff 1, 2, 4, 8, 10, 10, 10 s; writes are never retried. Browser calls go through the `/backend/*` rewrite in `next.config.ts` to `API_URL`.

| Admin page (`app/(admin)/…`) | Component | Endpoint(s) | Gap for maternal work |
| --- | --- | --- | --- |
| `/` | `overview.tsx` | `/admin/dashboard`, `/admin/appointments` | none |
| `/appointments`, `/appointments/[id]`, `/appointments/review` | `directory-page`, `appointment-profile`, `appointment-review` | `/admin/appointments[/:id]`, `/admin/appointments/review`, `/admin/appointments/:id/review`, `/admin/payments/:id/status`, `/admin/doctors` | none |
| `/patients`, `/patients/[id]` | `directory-page`, `patient-profile` | `/admin/patients[/:id]`, `/admin/patients/:id/email`, `/admin/users/:id/status` | No pregnancy info. The maternal detail page will be separate. |
| `/patients/family-care[/id]` | `family-care` | `/admin/family-care[/:id]` | none |
| `/doctors`, `/doctors/[id]` | `directory-page`, `doctor-profile` | `/admin/doctors?search=`, `/admin/doctors/:id`, `/password-reset`, `/admin/users/:id/status` | Ob/Gyn filter: `search=` already matches `specialization` by `LIKE`. A dedicated filter would need a new optional `specialization` query param (additive) and a decision on free-text values (**D7**). |
| `/doctors/applications[/id]` | `doctor-applications` | `/admin/doctor-applications…` | none |
| `/finance`, `/finance/revenue`, `/finance/payouts`, `/finance/doctor-payouts` | `revenue-page`, `payouts`, `doctor-payouts` | `/admin/revenue`, `/admin/payouts/*`, `/admin/doctor-payouts/*`, ledger adjustments | **Do not touch.** Mama Cares money views go on new, separate pages. |
| `/hmos…` (5 pages) | HMO components | `/admin/hmos/*`, `/admin/hmo-applications/*`, `/admin/hmo-link-requests/*` | none |
| `/lab-results[/id]` | `lab-result-profile` | `/admin/lab-results/*` | none |
| `/pharmacy…` (6 pages) | pharmacy components | `/admin/pharmacies/*`, `/admin/orders/*`, `/admin/product-categories/*`, `/admin/pharmacy-applications/*` | none |
| `/blog…` (6 pages) | blog components | `/admin/blog/{posts,categories,authors,analytics,uploads}` | Maternal categories can be created here today; **no backend change needed**. |
| `/mail…`, `/notifications` | mail components | `/admin/mail/*`, `/admin/patients/:id/push` | none |
| `/downloads` | `downloads-page` | `/admin/download-clicks`, `/admin/download-clicks/report` | Mama Cares clicks can be split out by `page`, with no schema change (§7). |
| `/settings`, `/settings/fees`, `/settings/appointment-pricing`, `/settings/team`, `/account` | `fees-page`, `appointment-pricing`, `team-page` | `/admin/commercial-fees`, `/admin/appointment-packages`, `/admin/team/*`, `/admin/me[/password]` | **No admin endpoint edits `app_settings`**, so a feature-flag toggle needs a new endpoint (D6). |
| *(new)* Maternal patients, alerts queue, content | (none) | none | **All new**: `/admin/maternal/*` endpoints plus a new `maternal` admin area in `src/lib/admin-access.ts` and its mirror in admin `lib/admin-access.ts` (both shared; additive key). Which staff roles see it: **D8**. |
| *(new)* Mama Cares subscriptions and payments | (none) | none | Blocked on D1. |

---

## 7. Landing page or data → endpoint(s) or owning store → gap or duplication

| Page / data | Endpoint or store | Gap / duplication |
| --- | --- | --- |
| `(site)/blog`, `/blog/[slug]`, `/blog/page/[page]`, `/blog/category|tag|author/[slug]`, `/blog/feed`, `app/blog-details` (legacy redirect) | `GET /blog/posts`, `/blog/posts/:slug`, `/blog/categories[/:slug]`, `/blog/authors/:slug`, `/blog/tags`, `/blog/sitemap`; beacons `POST /blog/posts/:slug/view`, `/blog/views/engagement`; `proxy.ts` blog route check | Owned by backend ✅. Maternal articles = new category in admin; existing URLs unchanged. |
| `app/api/revalidate` | Called by backend (`WEBSITE_REVALIDATE_SECRET`) | ✅ |
| `app/care/[token]` | `GET /care-summaries/:token` | ✅ owned by backend |
| `(landing)/app`, download badges (`components/download-tracker.tsx`) | `POST /download-clicks` beacon | ✅. **Mama Cares source without schema change:** send `page: "/mama-cares"` (or a utm). A new `app` column is possible but not needed (**D9**). |
| `app/api/track-click` | Forwards the old form-encoded beacon (cached old `/app` pages) to `POST /download-clicks` | ✅ keep as is |
| `app/review`, `app/review/export` (Basic Auth via `proxy.ts`) | **Own DB:** `lib/db.ts` (mysql2 pool from the site's `DATABASE_URL`) + `lib/campaigns.ts` reads the legacy `campaigns` table | **Duplicate store.** The backend already imported these clicks (`scripts/import-campaign-clicks.ts`, `download_clicks.legacy_id`), and the admin "App downloads" page shows them. **Proposal (not done):** confirm counts match, then retire `/review` and `lib/db.ts` + `lib/campaigns.ts`, and drop the site's `DATABASE_URL`. Needs owner approval. |
| `(site)/contact`, `support` (`submitContact`), newsletter (`subscribeNewsletter`), `delete-user` (`requestAccountDeletion`) | `app/actions.ts` → **email via Resend** (`lib/email.ts`) or a `mailto:` fallback; **not stored in the backend** | Not a DB, but the newsletter list and deletion requests exist **only in an inbox**. Proposal: backend endpoints for newsletter or waitlist and deletion requests. Rule 6: do not change the existing forms. |
| `(site)/hmo-partnership`, `pharmacy-partnership` | `POST /hmo-applications`, `POST /pharmacy-applications` | ✅ |
| `(site)/become-a-provider` | `POST /doctor-applications/documents`, `POST /doctor-applications` | ✅ |
| `(site)/reset-password` | `POST /auth/password/reset` | ✅ |
| `(site)/family-care`, `health-log`, `about`, `privacy`, `terms-and-conditions`, `redirect`, home | Static copy; `lib/site.ts` store links (`com.instantdoctor.app`, App Store `id6753775573`) | Family Care FAQ does **not** hard-code a price ✅ |
| *(new)* Mama Cares page | needs a public plans endpoint | **Gap:** no public plan or price endpoint exists (Family Care price is only behind auth). Blocked on D1. |
| *(new)* Mama Cares waitlist | none | **Gap:** the backend waitlist is authenticated and pharmacy-only (`user_id`, `latitude`, `longitude` NOT NULL). → new public endpoint plus new table, e.g. `marketing_waitlist`. |

---

## 8. Shared contract list (must stay byte-compatible)

1. Every route in §1, its auth, status codes and the error format `{error:{code,message,details}}`.
2. Every response field in `src/docs/components.ts`. New fields may be added; none may be removed, renamed or retyped.
3. Socket event names and payloads in `src/realtime/gateway.ts` (§3).
4. FCM `data.type` values sent by `integrations/push.ts`.
5. Idempotency semantics (`Idempotency-Key`, replay header, 409/422 codes).
6. Payment purposes, statuses, the `clientAction` shape, and webhook URLs and verification.
7. JWT claims (`sub`, `role` ∈ user, doctor) and the refresh-token rotation contract, for the app and all three portals.
8. `GET /settings` app document keys (`trial`, `anonymous`, `inappNotice`, `marquee`, `showMarquee`, `version`, `versionCode`, `forceUpdate`, `trialDoctor`).
9. All existing tables and columns (43 migrations, `0000`–`0041`), and the legacy `campaigns` table, which drizzle ignores (`tablesFilter: ['!campaigns']`).
10. Admin `GET /admin/me` `permissions` object (mirrored in admin `lib/admin-access.ts`).
11. Blog, care-summary, download-click and the patient waitlist behaviour (rule 6).

---

## 9. Decisions needed from the owner before Phase 1

| # | Question | Recommendation |
| --- | --- | --- |
| **D1 — DECIDED 2026-12-17** | Owner: **maternal appointments are priced separately and managed by the admin.** Bookings and payments reuse the existing booking pipeline and the `appointment` payment purpose (no ENUM change, no change to webhooks or payouts). The pricing model is still open (see the open question). The Mama Cares subscription is not in scope for now. | |
| D1 (original) | Mama Cares paid plan: a new `payments.purpose` value means `ALTER … MODIFY` of an ENUM, which breaks rule 2, and a fulfilment branch inside `modules/payments`, which rule 5 forbids. | For v1, book doctors through the **existing** `appointment` purpose, which already meets the acceptance criterion. Defer the Mama Cares subscription until you approve one reviewed ENUM append plus a fulfilment branch added next to (not inside) existing ones. Is a subscription required for v1? |
| **D2** | Maternal alert notifications: a new `notifications.type` is an ENUM change, and old patient and doctor app versions may not parse an unknown type. | Keep alerts in a new `maternal_alerts` table. Notify by push and email only, not as a `notifications` row. |
| **D3** | Maternal vitals: reusing `vital_readings` needs a `care_plans` row (kind ENUM) and would show up in the Instant Doctor app's care plans and **the public care-summary share link**. | Use a new `maternal_vitals` table (BP, weight, glucose, fetal movements), separate from `vital_readings`. |
| **D4** | Accounts: Mama Cares sign-up creates normal `users` rows, so the same login works in Instant Doctor, and verification and welcome emails say "Instant Doctor". Acceptable? | Accept a shared account in v1. Add an optional `X-Client-App` header (ignored by old code) so Mama Cares-branded emails can come later. |
| **D5** | "Assigned doctor": the backend has no standing patient–doctor assignment, and **the doctor app is not in these repos**, so "an urgent flag on the assigned doctor's view" cannot be shown in the doctor app. | Admin assigns a doctor in the Maternal section. The doctor gets push and email for urgent alerts. Doctor-app UI is out of scope unless you add that repo. |
| **D6** | Feature-flag mechanism | A new `app_settings` row `feature_flags` (no migration; the table already exists), read by a new public `GET /maternal/config` and editable via a new admin endpoint. Plus an env kill-switch `MATERNAL_ENABLED` (default `false`) for the backend. |
| **D7** | Ob/Gyn filter: `specialization` is free text | Additive optional `?specialization=` on `GET /admin/doctors` that matches a small synonym list (obstetric, gynae, gyne, O&G, OB/GYN). Default unchanged. Confirm the terms. |
| **D8** | Which admin staff roles can see and manage the Maternal section and alert queue? | `admin` manage, `clinical` manage, `operations` view, `support` view. Never `marketer` (patient medical data). |
| **D9** | Mama Cares download source | Use `page` or utm; no schema change. |
| **D10 — DECIDED 2026-12-17** | Owner: **no staging for now; everything is run and tested locally first** (local MAMP MySQL, `instant_doctor` and `instant_doctor_test`). Reminder: nothing is committed or pushed by this work, and pushing backend `main` applies migrations to production. | |
| D10 (original) | No staging environment, and **every push to backend `main` runs migrations on production**, with no tests in CI. | Before any maternal migration ships: create staging (separate DB, separate EC2 or compose project), or at least make the migration step manual for this release. Also add `npm test` to the CI `check` job. |
| **D11** | Approve retiring the site's `/review` dashboard and its own DB access (§7) once counts are verified? | Yes, after verification, in a later release. |
| **D12** | Mama Cares features with no backend at all (symptoms, birth-prep checklist, baby-week content, daily tips, care facilities, slots, reschedule, standing conversations): build now, keep device-local, or cut from v1? | v1: symptoms and fetal movements to the backend; birth-prep device-local; content through the blog (maternal category); slots, reschedule and standing chat cut. Use existing booking and per-appointment chat. |
| **D13** | Data export and account deletion endpoints do not exist (the site's deletion form only sends an email). Needed for the Phase 5 privacy screen. | Add `POST /users/me/deletion-request` and `GET /users/me/export` as new endpoints in a later phase, or list them as gaps. |
