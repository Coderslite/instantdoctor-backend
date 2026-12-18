import { env } from '../../config/env.js';
import {
  BRAND,
  button,
  codeBox,
  detailsTable,
  escapeHtml,
  heading,
  layout,
  muted,
  notice,
  paragraph,
  plainText,
} from './layout.js';

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

export type CodePurpose = 'register' | 'password_reset' | 'login';

const greeting = (firstName?: string | null) =>
  firstName?.trim() ? `Hi ${firstName.trim()},` : 'Hi there,';

const formatTime = (date: Date) =>
  `${date.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })} UTC`;

const CODE_COPY: Record<CodePurpose, { noun: string; intro: string; action: string }> = {
  register: {
    noun: 'verification code',
    intro:
      'Thanks for signing up for Instant Doctor. Use the code below to verify your email address and finish creating your account.',
    action: 'verify your email',
  },
  password_reset: {
    noun: 'password reset code',
    intro:
      'We received a request to reset the password for your Instant Doctor account. Use the code below to continue.',
    action: 'reset your password',
  },
  login: {
    noun: 'sign-in code',
    intro: 'Use the code below to sign in to your Instant Doctor account.',
    action: 'sign in',
  },
};

export function verificationCode(input: {
  code: string;
  purpose: CodePurpose;
  firstName?: string | null;
  expiresInMinutes: number;
}): RenderedMail {
  const copy = CODE_COPY[input.purpose];
  const subject = `${input.code} is your ${BRAND.name} ${copy.noun}`;
  const html = layout({
    preheader: `Your ${copy.noun} is ${input.code}. It expires in ${input.expiresInMinutes} minutes.`,
    body: [
      heading(`Your ${copy.noun}`),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(escapeHtml(copy.intro)),
      paragraph(`Your ${escapeHtml(copy.noun)} is <strong>${escapeHtml(input.code)}</strong>`),
      codeBox(input.code),
      paragraph(
        `This code expires in <strong>${input.expiresInMinutes} minutes</strong> and can only be used once.`,
      ),
      notice(
        `<strong>Keep this code private.</strong> ${escapeHtml(BRAND.name)} will never ask you for it by phone, email or chat. If you didn't try to ${escapeHtml(copy.action)}, you can safely ignore this email.`,
        'warning',
      ),
    ].join(''),
    numberFree: true,
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    copy.intro,
    '',
    `Your ${copy.noun} is ${input.code}`,
    '',
    `This code expires in ${input.expiresInMinutes} minutes and can only be used once.`,
    `Keep it private: ${BRAND.name} will never ask you for it. If you didn't try to ${copy.action}, you can ignore this email.`,
  ], { numberFree: true });
  return { subject, html, text };
}

export function welcome(input: { firstName?: string | null }): RenderedMail {
  const features: Array<[string, string]> = [
    [
      'Consult a doctor',
      'Book a video, voice or chat consultation with a licensed doctor in minutes.',
    ],
    ['Order medication', 'Get prescriptions and pharmacy essentials delivered to your door.'],
    [
      'Understand your lab results',
      'Upload results and have a doctor explain them in plain language.',
    ],
    ['Never miss a dose', 'Set medication reminders and track your treatment.'],
  ];
  const html = layout({
    preheader: 'Your account is ready. Here is how Instant Doctor can help you stay well.',
    body: [
      heading(`Welcome to ${BRAND.name}`),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        'Your account is ready. You now have a doctor in your pocket, whenever you need one. Here is what you can do:',
      ),
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;">${features
        .map(
          ([title, description]) => `
        <tr>
          <td style="padding:0 0 14px;vertical-align:top;width:28px;">
            <div style="width:20px;height:20px;border-radius:10px;background:#E0F5FD;text-align:center;font-family:${BRAND.font};font-size:12px;line-height:20px;font-weight:700;color:${BRAND.deep};">&#10003;</div>
          </td>
          <td style="padding:0 0 14px;font-family:${BRAND.font};font-size:14px;line-height:21px;color:${BRAND.body};">
            <strong style="color:${BRAND.ink};">${escapeHtml(title)}</strong><br>${escapeHtml(description)}
          </td>
        </tr>`,
        )
        .join('')}</table>`,
      button('Open Instant Doctor', env.WEBSITE_URL),
      muted('Your health information is private and only shared with the doctors you consult.'),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    `Welcome to ${BRAND.name}. Your account is ready. Here is what you can do:`,
    ...features.map(([title, description]) => `• ${title}: ${description}`),
    '',
    `Open Instant Doctor: ${env.WEBSITE_URL}`,
  ]);
  return { subject: `Welcome to ${BRAND.name}`, html, text };
}

export function signInAlert(input: {
  firstName?: string | null;
  device: string;
  ipAddress?: string | null;
  at: Date;
}): RenderedMail {
  const rows: Array<[string, string]> = [
    ['Device', input.device],
    ['Time', formatTime(input.at)],
    ...(input.ipAddress ? ([['IP address', input.ipAddress]] as Array<[string, string]>) : []),
  ];
  const html = layout({
    preheader: `New sign-in on ${input.device}. If this was you, no action is needed.`,
    body: [
      heading('New sign-in to your account'),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph('Your Instant Doctor account was just signed in to:'),
      detailsTable(rows),
      paragraph('If this was you, there is nothing else you need to do.'),
      notice(
        "<strong>Don't recognise this sign-in?</strong> Reset your password from the app straight away using <em>Forgot password</em>. This signs you out of every device.",
        'warning',
      ),
    ].join(''),
    footerNote: 'You are receiving this security alert because of a sign-in to your account.',
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    'Your Instant Doctor account was just signed in to:',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    "If this was you, there's nothing else to do. If not, reset your password from the app straight away using Forgot password.",
  ]);
  return { subject: `New sign-in to your ${BRAND.name} account`, html, text };
}

export function passwordChanged(input: { firstName?: string | null; at: Date }): RenderedMail {
  const html = layout({
    preheader: 'Your password was changed and you were signed out of all devices.',
    body: [
      heading('Your password was changed'),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        `The password for your Instant Doctor account was changed on <strong>${escapeHtml(formatTime(input.at))}</strong>. For your security, you've been signed out of all devices.`,
      ),
      notice(
        "<strong>Didn't change your password?</strong> Reset it now from the app using <em>Forgot password</em>, and contact our support team so we can secure your account.",
        'warning',
      ),
    ].join(''),
    footerNote: 'You are receiving this security notice because your account password changed.',
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    `The password for your Instant Doctor account was changed on ${formatTime(input.at)}. You've been signed out of all devices.`,
    '',
    "Didn't change your password? Reset it now from the app using Forgot password and contact our support team.",
  ]);
  return { subject: `Your ${BRAND.name} password was changed`, html, text };
}

/** Sent when our team starts a password reset for someone: a single-use link to the website. */
export function passwordResetLink(input: {
  firstName?: string | null;
  url: string;
  expiresInHours: number;
  signedOut: boolean;
}): RenderedMail {
  const expiry = `${input.expiresInHours} hour${input.expiresInHours === 1 ? '' : 's'}`;
  const signedOut = input.signedOut ? ' You have also been signed out of all devices.' : '';
  const html = layout({
    preheader: 'Use this link to choose a new password for your Instant Doctor account.',
    body: [
      heading('Reset your password'),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        `Our team has started a password reset for your Instant Doctor account. Use the button below to choose a new password.${signedOut}`,
      ),
      button('Choose a new password', input.url),
      muted(
        `This link works once and expires in <strong>${expiry}</strong>. If the button doesn't work, copy this address into your browser:<br><a href="${escapeHtml(input.url)}" style="color:${BRAND.deep};word-break:break-all;">${escapeHtml(input.url)}</a>`,
      ),
      notice(
        "<strong>Didn't expect this?</strong> Your current password keeps working until you choose a new one. Contact our support team if you think something is wrong.",
        'warning',
      ),
    ].join(''),
    footerNote: 'You are receiving this security notice because a password reset was started for your account.',
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    `Our team has started a password reset for your Instant Doctor account.${signedOut} Choose a new password here:`,
    '',
    input.url,
    '',
    `This link works once and expires in ${expiry}.`,
    '',
    "Didn't expect this? Your current password keeps working until you choose a new one. Contact our support team if you think something is wrong.",
  ]);
  return { subject: `Reset your ${BRAND.name} password`, html, text };
}

export interface OrderLine {
  name: string;
  quantity: number;
}

export function pharmacyNewOrder(input: {
  pharmacyName?: string | null;
  trackingId: string;
  customerName: string;
  items: OrderLine[];
  deliveryAddress?: string | null;
}): RenderedMail {
  const itemRows = input.items
    .map(
      (item, i) => `
    <tr>
      <td style="padding:11px 16px;${i ? `border-top:1px solid ${BRAND.border};` : ''}font-family:${BRAND.font};font-size:14px;color:${BRAND.ink};">${escapeHtml(item.name)}</td>
      <td align="right" style="padding:11px 16px;${i ? `border-top:1px solid ${BRAND.border};` : ''}font-family:${BRAND.font};font-size:14px;font-weight:600;color:${BRAND.ink};white-space:nowrap;">&times; ${escapeHtml(item.quantity)}</td>
    </tr>`,
    )
    .join('');
  const html = layout({
    preheader: `New paid order ${input.trackingId} from ${input.customerName}.`,
    body: [
      heading('You have a new order'),
      paragraph(
        escapeHtml(input.pharmacyName?.trim() ? `Hello ${input.pharmacyName.trim()},` : 'Hello,'),
      ),
      paragraph('A customer has placed and paid for an order. Please prepare it for delivery.'),
      detailsTable([
        ['Order', input.trackingId],
        ['Customer', input.customerName],
        ...(input.deliveryAddress
          ? ([['Deliver to', input.deliveryAddress]] as Array<[string, string]>)
          : []),
      ]),
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;border:1px solid ${BRAND.border};border-radius:12px;border-collapse:separate;">
        <tr><td colspan="2" style="padding:11px 16px;background:${BRAND.panel};border-radius:12px 12px 0 0;font-family:${BRAND.font};font-size:12px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;color:${BRAND.muted};">Items</td></tr>
        ${itemRows}
      </table>`,
      muted('Update the order status from your pharmacy dashboard as you process it.'),
    ].join(''),
  });
  const text = plainText([
    input.pharmacyName?.trim() ? `Hello ${input.pharmacyName.trim()},` : 'Hello,',
    '',
    'A customer has placed and paid for an order. Please prepare it for delivery.',
    `Order: ${input.trackingId}`,
    `Customer: ${input.customerName}`,
    input.deliveryAddress ? `Deliver to: ${input.deliveryAddress}` : null,
    '',
    'Items:',
    ...input.items.map((item) => `• ${item.name} × ${item.quantity}`),
  ]);
  return { subject: `New order ${input.trackingId} – ${BRAND.name}`, html, text };
}

const ORDER_STATUS_COPY: Record<string, { label: string; message: string }> = {
  pending: {
    label: 'Order received',
    message: 'We have received your order and sent it to the pharmacy.',
  },
  processing: {
    label: 'Order accepted',
    message: 'The pharmacy accepted your order and is preparing it now.',
  },
  delivering: { label: 'Out for delivery', message: 'Your order is on its way to you.' },
  completed: {
    label: 'Delivered',
    message:
      'Your order has been delivered. We hope you feel better soon — you can rate the pharmacy in the app.',
  },
  cancelled: { label: 'Cancelled', message: 'The pharmacy could not fulfil your order.' },
};

export function orderStatusUpdate(input: {
  firstName?: string | null;
  trackingId: string;
  status: string;
  items: OrderLine[];
  total: string;
  pharmacyName?: string | null;
  /** Extra context: ETA, rider details, cancellation reason and refund. */
  note?: string | null;
}): RenderedMail {
  const copy = ORDER_STATUS_COPY[input.status] ?? {
    label: input.status,
    message: 'Your order status has changed.',
  };
  const html = layout({
    preheader: `${copy.label}: order ${input.trackingId}. ${copy.message}`,
    body: [
      heading(copy.label),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(escapeHtml(copy.message)),
      ...(input.note
        ? [notice(escapeHtml(input.note), input.status === 'cancelled' ? 'warning' : 'info')]
        : []),
      detailsTable([
        ['Order', input.trackingId],
        ...(input.pharmacyName
          ? ([['Pharmacy', input.pharmacyName]] as Array<[string, string]>)
          : []),
        ['Status', copy.label],
        ['Items', input.items.map((item) => `${item.name} × ${item.quantity}`).join(', ')],
        ['Total', input.total],
      ]),
      muted('You can follow your order any time from the Orders tab in the app.'),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    copy.message,
    input.note,
    `Order: ${input.trackingId}`,
    input.pharmacyName ? `Pharmacy: ${input.pharmacyName}` : null,
    `Status: ${copy.label}`,
    `Items: ${input.items.map((item) => `${item.name} × ${item.quantity}`).join(', ')}`,
    `Total: ${input.total}`,
  ]);
  return { subject: `${copy.label} – order ${input.trackingId}`, html, text };
}

export interface ReceiptGroup {
  pharmacyName: string;
  trackingId: string;
  lines: Array<{ name: string; quantity: number; amount: string }>;
  subtotal: string;
  deliveryFee: string;
}

/** Customer receipt sent once a pharmacy order is paid. */
export function orderReceipt(input: {
  firstName?: string | null;
  paidAt: Date;
  address?: string | null;
  groups: ReceiptGroup[];
  subtotal: string;
  deliveryFee: string;
  serviceCharge: string;
  /** Prescribed medicines paid by the customer's HMO, e.g. "₦4,000 (Avon HMO)". */
  hmoCovered?: string | null;
  total: string;
}): RenderedMail {
  const cell = (html: string, opts = '') =>
    `<td ${opts} style="padding:9px 16px;font-family:${BRAND.font};font-size:14px;color:${BRAND.ink};">${html}</td>`;
  const groups = input.groups
    .map(
      (g) => `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 16px;border:1px solid ${BRAND.border};border-radius:12px;border-collapse:separate;">
        <tr><td colspan="2" style="padding:11px 16px;background:${BRAND.panel};border-radius:12px 12px 0 0;font-family:${BRAND.font};font-size:13px;font-weight:700;color:${BRAND.ink};">${escapeHtml(g.pharmacyName)} <span style="font-weight:400;color:${BRAND.muted};">· ${escapeHtml(g.trackingId)}</span></td></tr>
        ${g.lines.map((l) => `<tr>${cell(`${escapeHtml(l.name)} &times; ${escapeHtml(l.quantity)}`)}${cell(escapeHtml(l.amount), 'align="right"')}</tr>`).join('')}
        <tr>${cell(`<span style="color:${BRAND.muted};">Delivery</span>`)}${cell(escapeHtml(g.deliveryFee), 'align="right"')}</tr>
      </table>`,
    )
    .join('');
  const totals = detailsTable([
    ['Medicines', input.subtotal],
    ['Delivery', input.deliveryFee],
    ...(input.hmoCovered ? [['Covered by your HMO', `− ${input.hmoCovered}`] as [string, string]] : []),
    ['Service charge', input.serviceCharge],
    ['Total paid', input.total],
  ]);
  const html = layout({
    preheader: `Receipt for your order — ${input.total} paid.`,
    body: [
      heading('Thanks for your order'),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        input.groups.length > 1
          ? `Your order was sent to ${input.groups.length} pharmacies. Each one will deliver its items and you will get updates as they do.`
          : 'Your order was sent to the pharmacy. You will get updates as it is prepared and delivered.',
      ),
      ...(input.address ? [detailsTable([['Delivering to', input.address]])] : []),
      groups,
      totals,
      muted(
        `Paid ${escapeHtml(formatTime(input.paidAt))}. Keep this email as your receipt. Track your order in the Instant Doctor app.`,
      ),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    'Thanks for your order. Here is your receipt.',
    input.address ? `Delivering to: ${input.address}` : null,
    '',
    ...input.groups.flatMap((g) => [
      `${g.pharmacyName} (${g.trackingId})`,
      ...g.lines.map((l) => `• ${l.name} × ${l.quantity} — ${l.amount}`),
      `  Delivery: ${g.deliveryFee}`,
      '',
    ]),
    `Medicines: ${input.subtotal}`,
    `Delivery: ${input.deliveryFee}`,
    input.hmoCovered ? `Covered by your HMO: − ${input.hmoCovered}` : null,
    `Service charge: ${input.serviceCharge}`,
    `Total paid: ${input.total}`,
  ]);
  return { subject: `Your receipt – ${input.total} – ${BRAND.name}`, html, text };
}

const ISSUE_LABELS: Record<string, string> = {
  missing_item: 'Missing item',
  wrong_item: 'Wrong item',
  damaged: 'Damaged item',
  late: 'Late delivery',
  not_delivered: 'Not delivered',
  quality: 'Product quality',
  other: 'Other',
};
export const issueLabel = (category: string) => ISSUE_LABELS[category] ?? 'Other';

/** Tells a pharmacy a customer reported a problem with an order. */
export function pharmacyOrderIssue(input: {
  pharmacyName?: string | null;
  trackingId: string;
  customerName: string;
  category: string;
  message: string;
}): RenderedMail {
  const label = issueLabel(input.category);
  const html = layout({
    preheader: `${input.customerName} reported "${label}" on order ${input.trackingId}.`,
    body: [
      heading('A customer reported a problem'),
      paragraph(
        escapeHtml(input.pharmacyName?.trim() ? `Hello ${input.pharmacyName.trim()},` : 'Hello,'),
      ),
      paragraph(
        'Please review it and respond from your pharmacy workspace — the customer is notified when you do.',
      ),
      detailsTable([
        ['Order', input.trackingId],
        ['Customer', input.customerName],
        ['Problem', label],
      ]),
      notice(escapeHtml(input.message), 'warning'),
    ].join(''),
  });
  const text = plainText([
    'A customer reported a problem with an order.',
    `Order: ${input.trackingId}`,
    `Customer: ${input.customerName}`,
    `Problem: ${label}`,
    '',
    input.message,
  ]);
  return { subject: `Problem reported on order ${input.trackingId}`, html, text };
}

/** Tells a pharmacy it received a review. */
export function pharmacyNewReview(input: {
  pharmacyName?: string | null;
  trackingId: string;
  rating: number;
  comment?: string | null;
}): RenderedMail {
  const stars = '★'.repeat(input.rating) + '☆'.repeat(5 - input.rating);
  const html = layout({
    preheader: `New ${input.rating}-star review for order ${input.trackingId}.`,
    body: [
      heading('You received a review'),
      paragraph(
        escapeHtml(input.pharmacyName?.trim() ? `Hello ${input.pharmacyName.trim()},` : 'Hello,'),
      ),
      detailsTable([
        ['Order', input.trackingId],
        ['Rating', stars],
      ]),
      ...(input.comment ? [notice(escapeHtml(input.comment))] : []),
      muted('You can reply publicly from the Reviews page of your workspace.'),
    ].join(''),
  });
  const text = plainText([
    `New ${input.rating}-star review for order ${input.trackingId}.`,
    input.comment,
  ]);
  return { subject: `New ${input.rating}-star review – ${BRAND.name}`, html, text };
}

const naira = (amount: number) => `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const PAYOUT_COPY = {
  requested: { subject: 'Withdrawal request received', title: 'We received your withdrawal request', body: 'It is being reviewed and will be sent to your bank account shortly. You will get another email when it is paid.' },
  scheduled: { subject: 'Your weekly payout is on its way', title: 'Your weekly payout is being prepared', body: 'Your available earnings for the week are being sent to your bank account. You will get another email when it is paid.' },
  paid: { subject: 'Payout sent to your bank', title: 'Your payout has been sent', body: 'The money has been sent to your bank account. Depending on your bank, it may take a few minutes to reflect.' },
  failed: { subject: 'Payout could not be completed', title: 'Your payout did not go through', body: 'The bank transfer failed, so the amount is back in your available balance. Check your bank details in the workspace; we will try again with your next payout.' },
  rejected: { subject: 'Withdrawal request declined', title: 'Your withdrawal request was declined', body: 'The amount is back in your available balance.' },
} as const;

export function pharmacyPayoutUpdate(input: {
  event: keyof typeof PAYOUT_COPY;
  pharmacyName?: string | null;
  amount: number;
  reference: string;
  bankName: string;
  accountNumber: string;
  reason?: string | null;
}): RenderedMail {
  const copy = PAYOUT_COPY[input.event];
  const account = `${input.bankName} · ••••${input.accountNumber.slice(-4)}`;
  const html = layout({
    preheader: `${copy.title}: ${naira(input.amount)}.`,
    body: [
      heading(copy.title),
      paragraph(escapeHtml(input.pharmacyName?.trim() ? `Hello ${input.pharmacyName.trim()},` : 'Hello,')),
      paragraph(escapeHtml(copy.body)),
      detailsTable([
        ['Amount', naira(input.amount)],
        ['Bank account', account],
        ['Reference', input.reference],
      ]),
      ...(input.reason ? [notice(escapeHtml(`Reason: ${input.reason}`), 'warning')] : []),
      muted('See every payout and earning on the Earnings & payouts page of your workspace.'),
    ].join(''),
  });
  return { subject: `${copy.subject} – ${BRAND.name}`, html, text: plainText([copy.title, copy.body, `Amount: ${naira(input.amount)}`, `Bank account: ${account}`, `Reference: ${input.reference}`, input.reason ? `Reason: ${input.reason}` : null]) };
}

export function pharmacyBankAccountChanged(input: { pharmacyName?: string | null; bankName: string; accountNumber: string; accountName: string; changedBy: string; at: Date }): RenderedMail {
  const account = `${input.bankName} · ••••${input.accountNumber.slice(-4)}`;
  const html = layout({
    preheader: 'Your payout bank account was changed.',
    body: [
      heading('Payout bank account changed'),
      paragraph(escapeHtml(input.pharmacyName?.trim() ? `Hello ${input.pharmacyName.trim()},` : 'Hello,')),
      paragraph('Future payouts will be sent to this account:'),
      detailsTable([
        ['Account', account],
        ['Account name', input.accountName],
        ['Changed by', input.changedBy],
        ['When', formatTime(input.at)],
      ]),
      notice('If you did not make this change, sign in and change your password immediately, then contact Instant Doctor support.', 'warning'),
    ].join(''),
  });
  return { subject: `Payout bank account changed – ${BRAND.name}`, html, text: plainText(['Your payout bank account was changed.', `Account: ${account} (${input.accountName})`, `Changed by: ${input.changedBy}`, 'If you did not make this change, contact Instant Doctor support immediately.']) };
}

export function opsPayoutRequested(input: { pharmacyName: string; amount: number; reference: string; trigger: 'on_demand' | 'scheduled'; count?: number }): RenderedMail {
  const title = input.trigger === 'scheduled' ? `Weekly payouts ready for approval (${input.count ?? 1})` : `Withdrawal request from ${input.pharmacyName}`;
  const html = layout({
    preheader: `${title}: ${naira(input.amount)}.`,
    body: [
      heading(title),
      detailsTable(input.trigger === 'scheduled' ? [['Payouts', String(input.count ?? 1)], ['Total', naira(input.amount)]] : [['Pharmacy', input.pharmacyName], ['Amount', naira(input.amount)], ['Reference', input.reference]]),
      button('Review payouts', `${env.ADMIN_URL}/finance/payouts`),
    ].join(''),
  });
  return { subject: `${title} – ${BRAND.name}`, html, text: plainText([title, `Amount: ${naira(input.amount)}`, `Review: ${env.ADMIN_URL}/finance/payouts`]) };
}

const money = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat('en-NG', { style: 'currency', currency, minimumFractionDigits: 2 }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
};

const DOCTOR_PAYOUT_COPY = {
  requested: { subject: 'Withdrawal request received', title: 'We received your withdrawal request', body: 'It is being reviewed and will be sent to your bank account shortly. You will get another email when it is paid.' },
  scheduled: { subject: 'Your weekly earnings are on their way', title: 'Your weekly payout is being prepared', body: 'Your available consultation earnings for the week are being sent to your bank account. You will get another email when it is paid.' },
  paid: { subject: 'Payout sent to your bank', title: 'Your payout has been sent', body: 'The money has been sent to your bank account. Depending on your bank, it may take a little while to reflect.' },
  failed: { subject: 'Payout could not be completed', title: 'Your payout did not go through', body: 'The transfer failed, so the amount is back in your available balance. Check your bank details in the app; we will try again with your next payout.' },
  rejected: { subject: 'Withdrawal request declined', title: 'Your withdrawal request was declined', body: 'The amount is back in your available balance.' },
} as const;

export function doctorPayoutUpdate(input: {
  event: keyof typeof DOCTOR_PAYOUT_COPY;
  doctorName?: string | null;
  amount: number;
  currency: string;
  reference: string;
  bankName: string;
  accountNumber: string;
  reason?: string | null;
}): RenderedMail {
  const copy = DOCTOR_PAYOUT_COPY[input.event];
  const account = `${input.bankName} · ••••${input.accountNumber.slice(-4)}`;
  const amount = money(input.amount, input.currency);
  const html = layout({
    preheader: `${copy.title}: ${amount}.`,
    body: [
      heading(copy.title),
      paragraph(escapeHtml(input.doctorName?.trim() ? `Hello Dr ${input.doctorName.trim()},` : 'Hello,')),
      paragraph(escapeHtml(copy.body)),
      detailsTable([
        ['Amount', amount],
        ['Bank account', account],
        ['Reference', input.reference],
      ]),
      ...(input.reason ? [notice(escapeHtml(`Reason: ${input.reason}`), 'warning')] : []),
      muted('See every earning and payout on the Earnings screen of the Instant Doctor doctor app.'),
    ].join(''),
  });
  return { subject: `${copy.subject} – ${BRAND.name}`, html, text: plainText([copy.title, copy.body, `Amount: ${amount}`, `Bank account: ${account}`, `Reference: ${input.reference}`, input.reason ? `Reason: ${input.reason}` : null]) };
}

export function doctorBankAccountChanged(input: { doctorName?: string | null; bankName: string; accountNumber: string; accountName: string; at: Date }): RenderedMail {
  const account = `${input.bankName} · ••••${input.accountNumber.slice(-4)}`;
  const html = layout({
    preheader: 'Your payout bank account was changed.',
    body: [
      heading('Payout bank account changed'),
      paragraph(escapeHtml(input.doctorName?.trim() ? `Hello Dr ${input.doctorName.trim()},` : 'Hello,')),
      paragraph('Your consultation earnings will be paid to this account from now on:'),
      detailsTable([
        ['Account', account],
        ['Account name', input.accountName],
        ['When', formatTime(input.at)],
      ]),
      notice('If you did not make this change, change your password immediately and contact Instant Doctor support.', 'warning'),
    ].join(''),
  });
  return { subject: `Payout bank account changed – ${BRAND.name}`, html, text: plainText(['Your payout bank account was changed.', `Account: ${account} (${input.accountName})`, 'If you did not make this change, contact Instant Doctor support immediately.']) };
}

export function opsDoctorPayouts(input: { count: number; totals: Record<string, number>; doctorName?: string; trigger: 'on_demand' | 'scheduled' }): RenderedMail {
  const title = input.trigger === 'scheduled' ? `Weekly doctor payouts ready for approval (${input.count})` : `Withdrawal request from Dr ${input.doctorName ?? ''}`.trim();
  const totals = Object.entries(input.totals).map(([c, a]) => money(a, c)).join(' + ');
  const html = layout({
    preheader: `${title}: ${totals}.`,
    body: [heading(title), detailsTable([['Payouts', String(input.count)], ['Total', totals]]), button('Review doctor payouts', `${env.ADMIN_URL}/finance/doctor-payouts`)].join(''),
  });
  return { subject: `${title} – ${BRAND.name}`, html, text: plainText([title, `Total: ${totals}`, `Review: ${env.ADMIN_URL}/finance/doctor-payouts`]) };
}

export function opsAppointmentsReview(input: { count: number; noActivity: number; notAccepted: number }): RenderedMail {
  const title = `${input.count} consultation${input.count === 1 ? '' : 's'} need${input.count === 1 ? 's' : ''} review`;
  const html = layout({
    preheader: title,
    body: [
      heading(title),
      paragraph('These consultations ended but could not be closed automatically. Complete them (the doctor is paid) or cancel and refund the patient.'),
      detailsTable([
        ['No sign the doctor took part', String(input.noActivity)],
        ['Paid but no doctor accepted', String(input.notAccepted)],
      ]),
      button('Review consultations', `${env.ADMIN_URL}/appointments/review`),
    ].join(''),
  });
  return { subject: `${title} – ${BRAND.name}`, html, text: plainText([title, `Review: ${env.ADMIN_URL}/appointments/review`]) };
}

export function hmoAuthorizationRequested(input: { hmoName: string; patientName: string; enrolleeCode: string; planName: string; description: string; amount: number; note?: string | null }): RenderedMail {
  const title = `Approval needed: ${input.description}`;
  const amount = `₦${input.amount.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
  const html = layout({
    preheader: `${input.patientName} (${input.enrolleeCode}) needs approval for ${input.description}.`,
    body: [
      heading('A member needs your approval'),
      paragraph(escapeHtml(`Hello ${input.hmoName},`)),
      paragraph('One of your members has asked for a service that needs your approval under our agreement. Approve it to issue a PA code, or decline it with a reason.'),
      detailsTable([
        ['Member', `${input.patientName} · ${input.enrolleeCode}`],
        ['Plan', input.planName],
        ['Service', input.description],
        ['Your share', amount],
        ...(input.note ? ([['Member’s note', input.note]] as Array<[string, string]>) : []),
      ]),
      button('Review in the HMO portal', `${env.HMO_PORTAL_URL}/approvals`),
    ].join(''),
  });
  return { subject: `${title} – ${BRAND.name}`, html, text: plainText([title, `Member: ${input.patientName} (${input.enrolleeCode})`, `Your share: ${amount}`, `Review: ${env.HMO_PORTAL_URL}/approvals`]) };
}

export function opsActivity(input: {
  activity: string;
  user: {
    id: string;
    name: string;
    email: string;
    phoneNumber?: string | null;
    country?: string | null;
  };
  at: Date;
}): RenderedMail {
  const rows: Array<[string, string]> = [
    ['Activity', input.activity],
    ['Customer', input.user.name || '—'],
    ['Email', input.user.email],
    ['Phone', input.user.phoneNumber || '—'],
    ['Country', input.user.country || '—'],
    ['User ID', input.user.id],
    ['Time', formatTime(input.at)],
  ];
  const html = layout({
    preheader: `${input.activity} by ${input.user.name || input.user.email}`,
    body: [
      heading(`New activity: ${input.activity}`),
      paragraph('A customer just completed an action in the app.'),
      detailsTable(rows),
    ].join(''),
    footerNote: 'Internal notification for the Instant Doctor operations team.',
  });
  const text = plainText([
    `New activity: ${input.activity}`,
    ...rows.map(([label, value]) => `${label}: ${value}`),
  ]);
  return {
    subject: `[Activity] ${input.activity} – ${input.user.name || input.user.email}`,
    html,
    text,
  };
}

export type AppointmentEvent = 'confirmed' | 'accepted' | 'completed' | 'cancelled';

export interface AppointmentEmailInput {
  event: AppointmentEvent;
  firstName?: string | null;
  doctorName?: string | null;
  packageName: string;
  isTrial: boolean;
  start: Date;
  end: Date;
  timeZone?: string | null;
  amount?: string | null;
}

function zoned(
  date: Date,
  timeZone: string | null | undefined,
  options: Intl.DateTimeFormatOptions,
) {
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: timeZone || 'UTC' }).format(
      date,
    );
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date);
  }
}

export function appointmentSchedule(start: Date, end: Date, timeZone?: string | null) {
  const date = zoned(start, timeZone, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const shortDate = zoned(start, timeZone, { weekday: 'short', day: 'numeric', month: 'short' });
  const from = zoned(start, timeZone, { hour: 'numeric', minute: '2-digit', hour12: true });
  const to = zoned(end, timeZone, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });
  return { date, shortDate, from, time: `${from} – ${to}` };
}

export function appointmentUpdate(input: AppointmentEmailInput): RenderedMail {
  const when = appointmentSchedule(input.start, input.end, input.timeZone);
  const doctor = input.doctorName?.trim() || null;
  const copy: Record<
    AppointmentEvent,
    { subject: string; title: string; lines: string[]; notice?: string }
  > = {
    confirmed: {
      subject: `Appointment confirmed – ${when.shortDate}, ${when.from}`,
      title: 'Your appointment is confirmed',
      lines: doctor
        ? [`Your consultation with ${doctor} is booked. We'll remind you before it starts.`]
        : [
            "Your consultation is booked and we're matching you with an available doctor.",
            "You'll get an email as soon as a doctor accepts your appointment.",
          ],
    },
    accepted: {
      subject: `${doctor ?? 'A doctor'} accepted your appointment`,
      title: `${doctor ?? 'Your doctor'} has accepted your appointment`,
      lines: [
        'Your doctor is ready for your consultation.',
        'At the scheduled time, open the app to chat with or call your doctor.',
      ],
    },
    completed: {
      subject: `Your consultation${doctor ? ` with ${doctor}` : ''} is complete`,
      title: 'Your consultation is complete',
      lines: [
        "Thank you for consulting with Instant Doctor. If your doctor added a prescription, you'll find it in the appointment in the app.",
        "We'd love to hear how it went. Rate your doctor in the app to help us keep care quality high.",
      ],
    },
    cancelled: {
      subject: `Your appointment on ${when.shortDate} was cancelled`,
      title: 'Your appointment was cancelled',
      lines: [`${doctor ?? 'Your doctor'} cancelled this appointment.`],
      notice:
        "<strong>Need to rebook?</strong> Reply to this email or contact our support team and we'll help you find another time.",
    },
  };
  const c = copy[input.event];
  const rows: Array<[string, string]> = [
    ['Doctor', doctor ?? 'Being assigned'],
    ['Date', when.date],
    ['Time', when.time],
    ['Consultation', input.isTrial ? `${input.packageName} (free trial)` : input.packageName],
    ...(input.amount && input.event === 'confirmed'
      ? ([['Amount paid', input.amount]] as Array<[string, string]>)
      : []),
  ];
  const html = layout({
    preheader: `${c.title}. ${when.date}, ${when.time}.`,
    body: [
      heading(c.title),
      paragraph(escapeHtml(greeting(input.firstName))),
      ...c.lines.map((line) => paragraph(escapeHtml(line))),
      detailsTable(rows),
      c.notice ? notice(c.notice, 'warning') : '',
      muted('Manage your appointments from the Appointments tab in the Instant Doctor app.'),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    ...c.lines,
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    c.notice ? '' : null,
    c.notice
      ? "Need to rebook? Reply to this email or contact our support team and we'll help you find another time."
      : null,
  ]);
  return { subject: c.subject, html, text };
}

// ─── Provider applications ───────────────────────────────────────────────────

const numberedSteps = (steps: Array<[string, string]>) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;">${steps
    .map(
      ([title, description], i) => `
    <tr>
      <td style="padding:0 0 14px;vertical-align:top;width:34px;">
        <div style="width:24px;height:24px;border-radius:12px;background:#E0F5FD;text-align:center;font-family:${BRAND.font};font-size:12px;line-height:24px;font-weight:700;color:${BRAND.deep};">${i + 1}</div>
      </td>
      <td style="padding:2px 0 14px;font-family:${BRAND.font};font-size:14px;line-height:21px;color:${BRAND.body};">
        <strong style="color:${BRAND.ink};">${escapeHtml(title)}</strong><br>${description}
      </td>
    </tr>`,
    )
    .join('')}</table>`;

export function doctorApplicationReceived(input: {
  firstName: string;
  reference: string;
}): RenderedMail {
  const html = layout({
    preheader: 'We have your application and will review it within 3–5 working days.',
    body: [
      heading('We received your application'),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        `Thank you for applying to join ${escapeHtml(BRAND.name)} as a provider. Our clinical team will check your details and documents, and we will email you as soon as a decision is made, usually within <strong>3–5 working days</strong>.`,
      ),
      detailsTable([
        ['Application reference', input.reference],
        ['Status', 'Under review'],
      ]),
      notice(
        'Keep the password you created safe. Once you are approved you will use it, with this email address, to sign in to the Instant Doctor for Doctors app.',
      ),
      muted('If we need anything else from you, we will reply to this email address.'),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    `Thank you for applying to join ${BRAND.name} as a provider. Our clinical team will check your details and documents, and we will email you when a decision is made, usually within 3–5 working days.`,
    '',
    `Application reference: ${input.reference}`,
    '',
    'Keep the password you created safe. Once approved, you will use it with this email address to sign in to the Instant Doctor for Doctors app.',
  ]);
  return { subject: `We received your ${BRAND.name} provider application`, html, text };
}

export function doctorApplicationApproved(input: {
  firstName: string;
  email: string;
}): RenderedMail {
  const stores = [
    `<a href="${escapeHtml(env.DOCTOR_APP_PLAY_STORE_URL)}" style="color:${BRAND.deep};font-weight:600;">Google Play</a>`,
    env.DOCTOR_APP_STORE_URL &&
      `<a href="${escapeHtml(env.DOCTOR_APP_STORE_URL)}" style="color:${BRAND.deep};font-weight:600;">App Store</a>`,
  ].filter(Boolean);
  const steps: Array<[string, string]> = [
    [
      'Download the doctor app',
      `Install <strong>Instant Doctor for Doctors</strong> from ${stores.join(' or ')}.`,
    ],
    [
      'Sign in',
      `Use <strong>${escapeHtml(input.email)}</strong> and the password you created when you applied. Forgot it? Tap “Forgot password” on the sign-in screen.`,
    ],
    ['Secure the app', 'Set a 4-digit PIN so only you can open your consultations.'],
    [
      'Finish your profile',
      'Add your working hours and payout account, then switch yourself to available to start receiving patients.',
    ],
  ];
  const html = layout({
    preheader: 'Your application was approved. Download the doctor app and sign in to get started.',
    body: [
      heading(`Welcome to ${BRAND.name}, Dr. ${input.firstName}`),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        'Good news: your provider application has been <strong>approved</strong> and your doctor account is ready. Here is how to get started:',
      ),
      numberedSteps(steps),
      button('Download the doctor app', env.DOCTOR_APP_PLAY_STORE_URL),
      muted('Questions about onboarding? Reply to this email and our provider team will help.'),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    'Your provider application has been approved and your doctor account is ready. To get started:',
    '',
    `1. Download Instant Doctor for Doctors: ${[env.DOCTOR_APP_PLAY_STORE_URL, env.DOCTOR_APP_STORE_URL].filter(Boolean).join(' or ')}`,
    `2. Sign in with ${input.email} and the password you created when you applied.`,
    '3. Set a 4-digit PIN to secure the app.',
    '4. Add your working hours and payout account, then switch yourself to available.',
  ]);
  return { subject: `You're approved: welcome to ${BRAND.name}`, html, text };
}

export function doctorApplicationRejected(input: {
  firstName: string;
  reason?: string | null;
}): RenderedMail {
  const html = layout({
    preheader: 'An update on your Instant Doctor provider application.',
    body: [
      heading('An update on your application'),
      paragraph(escapeHtml(greeting(input.firstName))),
      paragraph(
        `Thank you for your interest in joining ${escapeHtml(BRAND.name)}. After reviewing your application, we are unable to approve it at this time.`,
      ),
      input.reason ? notice(`<strong>Reviewer note:</strong> ${escapeHtml(input.reason)}`) : '',
      paragraph(
        `If you can address this, you are welcome to apply again at <a href="${escapeHtml(`${env.WEBSITE_URL}/become-a-provider`)}" style="color:${BRAND.deep};">${escapeHtml(env.WEBSITE_URL.replace(/^https?:\/\//, ''))}/become-a-provider</a>.`,
      ),
    ].join(''),
  });
  const text = plainText([
    greeting(input.firstName),
    '',
    `Thank you for your interest in joining ${BRAND.name}. After reviewing your application, we are unable to approve it at this time.`,
    input.reason ? `\nReviewer note: ${input.reason}` : null,
    '',
    `If you can address this, you are welcome to apply again at ${env.WEBSITE_URL}/become-a-provider`,
  ]);
  return { subject: `Your ${BRAND.name} provider application`, html, text };
}

export function opsDoctorApplication(input: {
  id: string;
  name: string;
  email: string;
  phoneNumber: string;
  specialization: string;
  country: string;
  at: Date;
}): RenderedMail {
  const rows: Array<[string, string]> = [
    ['Applicant', input.name],
    ['Email', input.email],
    ['Phone', input.phoneNumber],
    ['Specialty', input.specialization],
    ['Country', input.country],
    ['Submitted', formatTime(input.at)],
  ];
  const link = `${env.ADMIN_URL.replace(/\/$/, '')}/doctors/applications/${input.id}`;
  const html = layout({
    preheader: `${input.name} applied to join as a provider`,
    body: [
      heading('New provider application'),
      paragraph('A doctor has applied to join Instant Doctor and is waiting for review.'),
      detailsTable(rows),
      button('Review application', link),
    ].join(''),
    footerNote: 'Internal notification for the Instant Doctor operations team.',
  });
  const text = plainText([
    'New provider application',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    `Review: ${link}`,
  ]);
  return { subject: `[Provider application] ${input.name} – ${input.specialization}`, html, text };
}

// ─── HMO partnership applications ────────────────────────────────────────────

/** Applicants give their full name; greet them by the first part of it. */
const firstWord = (name: string) => name.trim().split(/\s+/)[0];

export function hmoApplicationReceived(input: { name: string; organisation: string; reference: string }): RenderedMail {
  const html = layout({
    preheader: 'We have your HMO partnership application and will be in touch.',
    body: [
      heading('We received your application'),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph(
        `Thank you for applying to partner with ${escapeHtml(BRAND.name)} on behalf of <strong>${escapeHtml(input.organisation)}</strong>. Our partnerships team will review your application and get in touch to agree plans and tariffs.`,
      ),
      detailsTable([
        ['Application reference', input.reference],
        ['Status', 'Under review'],
      ]),
      muted('Once your HMO is registered, we will email your sign-in details for the HMO partner portal.'),
    ].join(''),
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `Thank you for applying to partner with ${BRAND.name} on behalf of ${input.organisation}. Our partnerships team will review your application and get in touch to agree plans and tariffs.`,
    '',
    `Application reference: ${input.reference}`,
    '',
    'Once your HMO is registered, we will email your sign-in details for the HMO partner portal.',
  ]);
  return { subject: `We received your ${BRAND.name} HMO partnership application`, html, text };
}

export function hmoApplicationApproved(input: {
  name: string;
  organisation: string;
  email: string;
  password: string;
  portalUrl: string;
}): RenderedMail {
  const portal = input.portalUrl.replace(/\/$/, '');
  const steps: Array<[string, string]> = [
    [
      'Sign in to the HMO portal',
      `Go to <a href="${escapeHtml(portal)}" style="color:${BRAND.deep};font-weight:600;">${escapeHtml(portal.replace(/^https?:\/\//, ''))}</a> and sign in with the details below.`,
    ],
    ['Choose your own password', 'You will be asked to replace the temporary password the first time you sign in.'],
    ['Add your members', 'Add your enrollees one by one or import them in bulk, and invite colleagues to your team.'],
  ];
  const html = layout({
    preheader: `${input.organisation} is now an ${BRAND.name} partner. Here are your portal sign-in details.`,
    body: [
      heading(`Welcome to ${BRAND.name}, ${input.organisation}`),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph(
        'Good news: your HMO partnership application has been <strong>approved</strong> and your HMO partner portal account is ready.',
      ),
      detailsTable([
        ['Portal', portal.replace(/^https?:\/\//, '')],
        ['Email', input.email],
        ['Temporary password', input.password],
      ]),
      numberedSteps(steps),
      button('Sign in to the HMO portal', portal),
      notice('Keep this email private. The temporary password stops working once you choose your own.'),
      muted('Questions about your agreement? Reply to this email and our partnerships team will help.'),
    ].join(''),
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `Your HMO partnership application for ${input.organisation} has been approved and your HMO partner portal account is ready.`,
    '',
    `Portal: ${portal}`,
    `Email: ${input.email}`,
    `Temporary password: ${input.password}`,
    '',
    'You will be asked to choose your own password the first time you sign in. Then add your members and invite your team.',
  ]);
  return { subject: `Your ${BRAND.name} HMO portal is ready`, html, text };
}

export function hmoApplicationRejected(input: { name: string; organisation: string; reason?: string | null }): RenderedMail {
  const html = layout({
    preheader: 'An update on your Instant Doctor HMO partnership application.',
    body: [
      heading('An update on your application'),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph(
        `Thank you for your interest in partnering with ${escapeHtml(BRAND.name)}. After reviewing the application for <strong>${escapeHtml(input.organisation)}</strong>, we are unable to approve it at this time.`,
      ),
      input.reason ? notice(`<strong>Reviewer note:</strong> ${escapeHtml(input.reason)}`) : '',
      muted('If your circumstances change, reply to this email or apply again on our website.'),
    ].join(''),
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `Thank you for your interest in partnering with ${BRAND.name}. After reviewing the application for ${input.organisation}, we are unable to approve it at this time.`,
    input.reason ? `\nReviewer note: ${input.reason}` : null,
    '',
    'If your circumstances change, reply to this email or apply again on our website.',
  ]);
  return { subject: `Your ${BRAND.name} HMO partnership application`, html, text };
}

export function opsHmoApplication(input: {
  id: string;
  organisation: string;
  contactName: string;
  email: string;
  phone: string | null;
  enrollees: string | null;
  services: string[];
  at: Date;
}): RenderedMail {
  const rows: Array<[string, string]> = [
    ['HMO', input.organisation],
    ['Contact', input.contactName],
    ['Email', input.email],
    ['Phone', input.phone ?? '—'],
    ['Enrollees', input.enrollees ?? '—'],
    ['Services', input.services.length ? input.services.join(', ') : '—'],
    ['Submitted', formatTime(input.at)],
  ];
  const link = `${env.ADMIN_URL.replace(/\/$/, '')}/hmos/applications/${input.id}`;
  const html = layout({
    preheader: `${input.organisation} applied to partner with Instant Doctor`,
    body: [
      heading('New HMO partnership application'),
      paragraph('An HMO has applied to partner with Instant Doctor and is waiting for review.'),
      detailsTable(rows),
      button('Review application', link),
    ].join(''),
    footerNote: 'Internal notification for the Instant Doctor operations team.',
  });
  const text = plainText(['New HMO partnership application', ...rows.map(([label, value]) => `${label}: ${value}`), '', `Review: ${link}`]);
  return { subject: `[HMO application] ${input.organisation}`, html, text };
}

// ─── Pharmacy partnership applications ───────────────────────────────────────

export function pharmacyApplicationReceived(input: { name: string; pharmacyName: string; reference: string }): RenderedMail {
  const html = layout({
    preheader: 'We have your pharmacy partnership application and will be in touch.',
    body: [
      heading('We received your application'),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph(
        `Thank you for applying to partner with ${escapeHtml(BRAND.name)} on behalf of <strong>${escapeHtml(input.pharmacyName)}</strong>. Our partnerships team will review your application, check your premises licence and may call to confirm a few details.`,
      ),
      detailsTable([
        ['Application reference', input.reference],
        ['Status', 'Under review'],
      ]),
      muted('Once your pharmacy is approved, we will email your sign-in details for the pharmacy portal.'),
    ].join(''),
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `Thank you for applying to partner with ${BRAND.name} on behalf of ${input.pharmacyName}. Our partnerships team will review your application, check your premises licence and may call to confirm a few details.`,
    '',
    `Application reference: ${input.reference}`,
    '',
    'Once your pharmacy is approved, we will email your sign-in details for the pharmacy portal.',
  ]);
  return { subject: `We received your ${BRAND.name} pharmacy application`, html, text };
}

export function pharmacyApplicationApproved(input: {
  name: string;
  pharmacyName: string;
  email: string;
  password: string;
  portalUrl: string;
}): RenderedMail {
  const portal = input.portalUrl.replace(/\/$/, '');
  const steps: Array<[string, string]> = [
    [
      'Sign in to the pharmacy portal',
      `Go to <a href="${escapeHtml(portal)}" style="color:${BRAND.deep};font-weight:600;">${escapeHtml(portal.replace(/^https?:\/\//, ''))}</a> and sign in with the details below.`,
    ],
    ['Choose your own password', 'You will be asked to replace the temporary password the first time you sign in.'],
    ['Set up your store', 'Add your opening hours, delivery fee, payout bank account and products. We switch your store on for patients once it is ready.'],
  ];
  const html = layout({
    preheader: `${input.pharmacyName} is now an ${BRAND.name} partner pharmacy. Here are your sign-in details.`,
    body: [
      heading(`Welcome to ${BRAND.name}, ${input.pharmacyName}`),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph('Good news: your pharmacy application has been <strong>approved</strong> and your pharmacy portal account is ready.'),
      detailsTable([
        ['Portal', portal.replace(/^https?:\/\//, '')],
        ['Email', input.email],
        ['Temporary password', input.password],
      ]),
      numberedSteps(steps),
      button('Sign in to the pharmacy portal', portal),
      notice('Keep this email private. The temporary password stops working once you choose your own.'),
      muted('Questions about getting set up? Reply to this email and our partnerships team will help.'),
    ].join(''),
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `Your pharmacy application for ${input.pharmacyName} has been approved and your pharmacy portal account is ready.`,
    '',
    `Portal: ${portal}`,
    `Email: ${input.email}`,
    `Temporary password: ${input.password}`,
    '',
    'You will be asked to choose your own password the first time you sign in. Then set up your store: opening hours, delivery fee, payout bank account and products.',
  ]);
  return { subject: `Your ${BRAND.name} pharmacy portal is ready`, html, text };
}

export function pharmacyApplicationRejected(input: { name: string; pharmacyName: string; reason?: string | null }): RenderedMail {
  const html = layout({
    preheader: 'An update on your Instant Doctor pharmacy application.',
    body: [
      heading('An update on your application'),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph(
        `Thank you for your interest in partnering with ${escapeHtml(BRAND.name)}. After reviewing the application for <strong>${escapeHtml(input.pharmacyName)}</strong>, we are unable to approve it at this time.`,
      ),
      input.reason ? notice(`<strong>Reviewer note:</strong> ${escapeHtml(input.reason)}`) : '',
      muted('If your circumstances change, reply to this email or apply again on our website.'),
    ].join(''),
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `Thank you for your interest in partnering with ${BRAND.name}. After reviewing the application for ${input.pharmacyName}, we are unable to approve it at this time.`,
    input.reason ? `\nReviewer note: ${input.reason}` : null,
    '',
    'If your circumstances change, reply to this email or apply again on our website.',
  ]);
  return { subject: `Your ${BRAND.name} pharmacy application`, html, text };
}

export function opsPharmacyApplication(input: {
  id: string;
  pharmacyName: string;
  contactName: string;
  email: string;
  phone: string;
  location: string;
  licenceNumber: string | null;
  at: Date;
}): RenderedMail {
  const rows: Array<[string, string]> = [
    ['Pharmacy', input.pharmacyName],
    ['Contact', input.contactName],
    ['Email', input.email],
    ['Phone', input.phone],
    ['Location', input.location],
    ['Premises licence', input.licenceNumber ?? '—'],
    ['Submitted', formatTime(input.at)],
  ];
  const link = `${env.ADMIN_URL.replace(/\/$/, '')}/pharmacy/applications/${input.id}`;
  const html = layout({
    preheader: `${input.pharmacyName} applied to partner with Instant Doctor`,
    body: [
      heading('New pharmacy application'),
      paragraph('A pharmacy has applied to partner with Instant Doctor and is waiting for review.'),
      detailsTable(rows),
      button('Review application', link),
    ].join(''),
    footerNote: 'Internal notification for the Instant Doctor operations team.',
  });
  const text = plainText(['New pharmacy application', ...rows.map(([label, value]) => `${label}: ${value}`), '', `Review: ${link}`]);
  return { subject: `[Pharmacy application] ${input.pharmacyName}`, html, text };
}

// ─── In-app assistant: alerts for the support team ──────────────────────────

/**
 * One alert for the team: someone needs a person, an emergency message,
 * feedback, or the assistant's spend cap. No health details from the chat,
 * only who and what kind of request, with a link to open it in the admin.
 */
export function opsAssistantAlert(input: OpsAlertInput): RenderedMail {
  return opsAlert(input, 'Internal notification for the Instant Doctor support team, from the in-app assistant.');
}

/** An urgent community item or an escalation. Never quotes a post. */
export function opsCommunityAlert(input: OpsAlertInput): RenderedMail {
  return opsAlert(input, 'Internal notification for the Mama Cares community moderators.');
}

interface OpsAlertInput {
  subject: string;
  title: string;
  intro: string;
  rows: Array<[string, string]>;
  link: string;
  linkLabel: string;
  urgent?: boolean;
  at: Date;
}

function opsAlert(input: OpsAlertInput, footerNote: string): RenderedMail {
  const rows: Array<[string, string]> = [...input.rows, ['When', formatTime(input.at)]];
  const html = layout({
    preheader: input.intro,
    body: [
      heading(input.title),
      input.urgent ? notice(escapeHtml(input.intro), 'warning') : paragraph(escapeHtml(input.intro)),
      detailsTable(rows),
      button(input.linkLabel, input.link),
    ].join(''),
    footerNote,
  });
  const text = plainText([input.title, input.intro, '', ...rows.map(([label, value]) => `${label}: ${value}`), '', `${input.linkLabel}: ${input.link}`]);
  return { subject: input.subject, html, text };
}

// ─── Admin team ──────────────────────────────────────────────────────────────

export function adminInvited(input: { name: string; invitedBy: string; roleLabel: string; roleDescription: string; email: string; password: string; adminUrl: string }): RenderedMail {
  const url = input.adminUrl.replace(/\/$/, '');
  const html = layout({
    preheader: `${input.invitedBy} added you to the Instant Doctor admin.`,
    body: [
      heading('You’ve been added to the Instant Doctor admin'),
      paragraph(escapeHtml(greeting(firstWord(input.name)))),
      paragraph(`${escapeHtml(input.invitedBy)} gave you <strong>${escapeHtml(input.roleLabel)}</strong> access to the Instant Doctor admin. ${escapeHtml(input.roleDescription)}`),
      detailsTable([
        ['Admin', url.replace(/^https?:\/\//, '')],
        ['Email', input.email],
        ['Temporary password', input.password],
      ]),
      button('Sign in to the admin', `${url}/login`),
      notice('You’ll be asked to choose your own password when you first sign in. Keep this email private: the temporary password stops working once you do.'),
    ].join(''),
    footerNote: 'Internal message for the Instant Doctor team.',
  });
  const text = plainText([
    greeting(firstWord(input.name)),
    '',
    `${input.invitedBy} gave you ${input.roleLabel} access to the Instant Doctor admin. ${input.roleDescription}`,
    '',
    `Admin: ${url}/login`,
    `Email: ${input.email}`,
    `Temporary password: ${input.password}`,
    '',
    'You’ll be asked to choose your own password when you first sign in.',
  ]);
  return { subject: `Your Instant Doctor admin access (${input.roleLabel})`, html, text };
}
