import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v : undefined));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    CORS_ORIGINS: z.string().default('*'),
    PUBLIC_BASE_URL: z.url().default('http://localhost:4000'),

    // Database selection lives in ./database.ts (DB_TARGET, DATABASE_URL_LOCAL/LIVE, ...).

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ACCESS_TTL: z.string().default('15m'),
    JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),

    // Push notifications (FCM) and Firestore migration share this service account.
    FIREBASE_SERVICE_ACCOUNT_PATH: optionalString,

    // Web API key of the legacy Firebase project; enables lazy password migration at login.
    FIREBASE_WEB_API_KEY: optionalString,

    MAIL_DRIVER: z.enum(['smtp', 'log']).default('log'),
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().positive().default(465),
    SMTP_SECURE: bool.default(true),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    MAIL_FROM: z.string().default('Instant Doctor <no-reply@instantdoctor.co>'),
    MAIL_REPLY_TO: z.string().default('contact@instantdoctor.co'),
    OPS_EMAIL: z.string().default('activities@instantdoctor.co'),
    MAIL_LOGO_URL: z.url().default('https://instantdoctor.co/images/logo.png'),
    /** Sender for official letters written in the admin Mail centre (must be a mailbox SMTP_USER may send as). */
    MAIL_OFFICIAL_FROM: z.string().default('Instant Doctor <contact@instantdoctor.co>'),
    MAIL_OFFICIAL_REPLY_TO: z.string().default('contact@instantdoctor.co'),
    /** Optional letterhead details; omitted from letters when unset. */
    MAIL_COMPANY_ADDRESS: optionalString,
    MAIL_COMPANY_PHONE: optionalString,
    /** Pause between messages in a bulk send, to stay under the mail provider's rate limits. */
    MAIL_BULK_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(400),
    WEBSITE_URL: z.url().default('https://instantdoctor.co'),
    /** Admin portal; linked from the operations email about new doctor applications. */
    ADMIN_URL: z.url().default('https://myadmin.instantdoctor.co'),
    /** HMO partner portal; linked from the email sent when an HMO application is approved. */
    HMO_PORTAL_URL: z.url().default('https://hmo.instantdoctor.co'),
    /** Where approved pharmacies sign in (link in their welcome email). */
    PHARMACY_PORTAL_URL: z.url().default('https://pharmacy.instantdoctor.co'),
    /** Store listings for the doctor app, sent to approved applicants. */
    DOCTOR_APP_PLAY_STORE_URL: z
      .url()
      .default('https://play.google.com/store/apps/details?id=com.instantdoctor.spec'),
    DOCTOR_APP_STORE_URL: optionalString.pipe(z.url().optional()),
    /** Matches REVALIDATE_SECRET on the website; when set, blog changes refresh the site's cache at once. */
    WEBSITE_REVALIDATE_SECRET: optionalString,

    GOOGLE_CLIENT_IDS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    APPLE_CLIENT_IDS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),

    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    PAYSTACK_SECRET_KEY: optionalString,
    FLUTTERWAVE_SECRET_KEY: optionalString,
    FLUTTERWAVE_WEBHOOK_HASH: optionalString,
    PAYMENT_REDIRECT_URL: z.url().default('https://instantdoctor.co/payment/complete'),

    EXCHANGE_RATE_URL: z.url().default('https://open.er-api.com/v6/latest/USD'),
    EXCHANGE_RATE_TTL_SECONDS: z.coerce.number().int().positive().default(3600),

    TRIAL_DOCTOR_ID: z.string().default('p3rzihnMKVQVU6pIroy1nQ5anXK2'),
    // An unpaid appointment holds the doctor's slot for this long before it stops blocking others.
    BOOKING_HOLD_MINUTES: z.coerce.number().int().positive().default(30),
    BOOKING_MIN_LEAD_MINUTES: z.coerce.number().int().nonnegative().default(5),

    /** `local` writes to UPLOAD_DIR and serves /files; `r2` stores in Cloudflare R2. */
    STORAGE_DRIVER: z.enum(['local', 'r2']).default('local'),
    R2_ACCOUNT_ID: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_BUCKET: optionalString,
    R2_PUBLIC_BUCKET: optionalString,
    R2_PRIVATE_BUCKET: optionalString,
    /** Public base URL of the bucket: a custom domain (https://files.instantdoctor.co) or its r2.dev URL. */
    R2_PUBLIC_URL: z.url().optional(),
    /** Overrides the R2 endpoint (any S3-compatible store, e.g. MinIO for local testing). */
    R2_ENDPOINT: z.url().optional(),
    UPLOAD_DIR: z.string().default('uploads'),
    FILE_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(7 * 24 * 3600)
      .default(3600),
    /** Lifetime of a presigned direct-upload URL. */
    UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),

    ENABLE_PUSH: bool.default(true),
    /** The sole doctor permitted to receive FCM pushes from a test database. */
    TEST_DOCTOR_PUSH_EMAIL: z.string().email().default('doc@mailinator.com'),
    /** Serve Swagger UI at /docs and the spec at /openapi.json. */
    API_DOCS_ENABLED: bool.default(true),
    /**
     * Hard kill-switch for Mama Cares (src/modules/maternal). Off by default: every
     * /maternal and /admin/maternal route answers 404 and GET /maternal/config reports
     * everything off. When on, the per-surface flags in app_settings decide (no deploy).
     */
    MATERNAL_ENABLED: bool.default(false),

    // ── In-app assistant (src/modules/assistant). Off unless ASSISTANT_ENABLED=true;
    // then the runtime flags in app_settings decide. With no model configured it still
    // works from rules and the knowledge base. ──
    ASSISTANT_ENABLED: bool.default(false),
    /** Admin test tools (send the Mama Cares check-in now). Off by default; never on a live database. */
    ASSISTANT_TEST_TOOLS: bool.default(false),
    /** Where a handover from the assistant to a person is emailed: someone needs a person, emergencies, a new message while they wait. Comma-separate several. */
    ASSISTANT_HANDOFF_EMAIL: z.string().default('contact@instantdoctor.co'),
    /** Where the assistant's other team emails go: feedback and the spend cap. Comma-separate several. */
    ASSISTANT_TEAM_EMAIL: z.string().default('no-reply@instantdoctor.co'),
    /** `anthropic` or `none` (rules and knowledge base only). */
    ASSISTANT_PROVIDER: z.enum(['anthropic', 'none']).default('none'),
    /** The model id; never hard-coded. Unset means no model calls. */
    ASSISTANT_MODEL: optionalString,
    ASSISTANT_API_KEY: optionalString,
    /** Longest reply the model may write, in tokens. */
    ASSISTANT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(4000).default(700),
    /** Model tokens one conversation may spend before it falls back to help articles. */
    ASSISTANT_MAX_CONVERSATION_TOKENS: z.coerce.number().int().min(1000).max(1_000_000).default(30_000),
    /** Messages one user may send the assistant per day (their own day, from the app's time zone; UTC if unknown). Emergencies are always answered. */
    ASSISTANT_DAILY_MESSAGE_LIMIT: z.coerce.number().int().min(1).max(1000).default(40),
    /** Monthly model spend cap in USD; past it the assistant answers from rules and articles only. */
    ASSISTANT_MONTHLY_SPEND_CAP_USD: z.coerce.number().min(0).max(100_000).default(20),
    /** The model's prices per million tokens, for the spend cap. Set them to the chosen model's prices. */
    ASSISTANT_PRICE_INPUT_PER_MTOK_USD: z.coerce.number().min(0).max(1000).default(1),
    ASSISTANT_PRICE_OUTPUT_PER_MTOK_USD: z.coerce.number().min(0).max(1000).default(5),
    /** Days to keep assistant transcripts before they are deleted. */
    ASSISTANT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(180),

    // ── Mama Cares community (src/modules/community). The switches live in app_settings
    // and all start off; the rest of its settings are in community.config.ts. ──
    /** Texts the phone codes. `none`: no codes can be sent, so the phone check stays off. `log` writes codes to the server log (never on a live database). */
    COMMUNITY_SMS_PROVIDER: z.enum(['none', 'log']).default('none'),
    /** `off`: posting needs no confirmed phone. Off for now everywhere, at the owner's request, as there is no SMS provider yet. `on` does nothing until there is one. */
    COMMUNITY_PHONE_CHECK: z.enum(['on', 'off']).default('off'),
    /** Reads posts the rules are unsure about. `none`: those posts wait for a moderator. */
    COMMUNITY_SCREENING_PROVIDER: z.enum(['anthropic', 'none']).default('none'),
    COMMUNITY_SCREENING_MODEL: optionalString,
    COMMUNITY_SCREENING_API_KEY: optionalString,
    /** Gets urgent community alerts while nobody is on the duty roster. Comma-separate several. */
    COMMUNITY_TEAM_EMAIL: z.string().default('no-reply@instantdoctor.co'),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.MAIL_DRIVER === 'smtp') {
      for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'] as const) {
        if (!cfg[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'required when MAIL_DRIVER=smtp' });
      }
    }
    if (cfg.STORAGE_DRIVER !== 'r2') return;
    const required = [
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_PRIVATE_BUCKET',
      'R2_PUBLIC_URL',
    ] as const;
    for (const key of required) {
      if (!cfg[key])
        ctx.addIssue({ code: 'custom', path: [key], message: 'required when STORAGE_DRIVER=r2' });
    }
    if (!cfg.R2_PUBLIC_BUCKET && !cfg.R2_BUCKET) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_PUBLIC_BUCKET'],
        message: 'required when STORAGE_DRIVER=r2',
      });
    }
    if ((cfg.R2_PUBLIC_BUCKET ?? cfg.R2_BUCKET) === cfg.R2_PRIVATE_BUCKET) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_PRIVATE_BUCKET'],
        message: 'must differ from the public bucket',
      });
    }
    if (!cfg.R2_ACCOUNT_ID && !cfg.R2_ENDPOINT) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_ACCOUNT_ID'],
        message: 'required when STORAGE_DRIVER=r2 (or set R2_ENDPOINT)',
      });
    }
  });

export type Env = z.infer<typeof schema>;

function load(): Env {
  const source = Object.fromEntries(
    Object.entries(process.env).map(([k, v]) => [k, v === '' ? undefined : v]),
  );
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${details.join('\n')}`);
  }
  return parsed.data;
}

export const env = load();
export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const corsOrigin: true | string[] =
  env.CORS_ORIGINS.trim() === '*'
    ? true
    : env.CORS_ORIGINS.split(',')
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter(Boolean);
