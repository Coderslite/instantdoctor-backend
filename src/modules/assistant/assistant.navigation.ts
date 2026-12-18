import type { AssistantApp } from '../../db/schema/index.js';
import { normalize } from './assistant.rules.js';

/**
 * Where things are in each app, taken from the apps' own screens. Navigation
 * only: no health content. `route` is a stable name each app maps to a screen
 * (unknown routes are ignored by the app, so old versions are safe).
 */
export interface NavigationTopic {
  key: string;
  title: string;
  /** Plain steps to get there. */
  steps: string;
  route?: string;
  keywords: string[];
}

const INSTANT_DOCTOR: NavigationTopic[] = [
  {
    key: 'book',
    title: 'Book a doctor',
    steps: 'On Home, tap "Talk to a doctor" (or Consult). Choose a consultation type, then a doctor and a time, and pay to confirm.',
    route: 'consult',
    keywords: ['book', 'booking', 'consult', 'consultation', 'see a doctor', 'talk to a doctor', 'doctor'],
  },
  {
    key: 'appointments',
    title: 'Your appointments',
    steps: 'Tap the Appt tab at the bottom. Open an appointment to see its time, chat with your doctor or join the call.',
    route: 'appointments',
    keywords: ['appointment', 'appointments', 'appt', 'missing appointment', 'my booking', 'upcoming'],
  },
  {
    key: 'chat_video',
    title: 'Chat and video calls',
    steps: 'Tap the Appt tab, open the appointment, then use Chat or Join call. For calls, allow the camera and microphone when your phone asks.',
    route: 'appointments',
    keywords: ['chat', 'video', 'call', 'camera', 'microphone', 'mic', 'sound', 'audio', 'join'],
  },
  {
    key: 'payments',
    title: 'Payments',
    steps: 'You pay when you book, by card or bank transfer. If a payment failed, open the appointment in the Appt tab to try again.',
    route: 'appointments',
    keywords: ['pay', 'payment', 'paid', 'card', 'transfer', 'failed payment', 'debited', 'charged'],
  },
  {
    key: 'results',
    title: 'Lab results',
    steps: 'On Home, tap Diagnostics (Lab Results) to see your results and download them.',
    route: 'lab_results',
    keywords: ['result', 'results', 'lab', 'diagnostics', 'test result'],
  },
  {
    key: 'prescriptions',
    title: 'Prescriptions',
    steps: 'Your prescriptions are on Home, on the prescriptions card. Open one to see it or order the medicines from a pharmacy.',
    route: 'prescriptions',
    keywords: ['prescription', 'prescriptions', 'medicine order', 'e-prescription'],
  },
  {
    key: 'orders',
    title: 'Pharmacy orders',
    steps: 'Tap the Orders tab at the bottom to see and track your pharmacy orders.',
    route: 'orders',
    keywords: ['order', 'orders', 'delivery', 'pharmacy', 'track'],
  },
  {
    key: 'account',
    title: 'Your account',
    steps: 'Tap the Profile tab, then "Your account" to change your name, contact details and address.',
    route: 'profile',
    keywords: ['account', 'profile', 'email', 'phone number', 'name', 'address', 'details'],
  },
  {
    key: 'login',
    title: 'Signing in',
    steps: 'On the sign-in screen, tap "Forgot password" to get a reset code by email. Check your spam folder if it does not arrive.',
    keywords: ['login', 'log in', 'sign in', 'password', 'forgot', 'code', 'otp', 'verification'],
  },
  {
    key: 'family',
    title: 'Family Care',
    steps: 'Tap the Profile tab, then "Family members" to add family and see Family Care.',
    route: 'family_care',
    keywords: ['family', 'family care', 'members', 'children', 'kids'],
  },
  {
    key: 'hmo',
    title: 'Your HMO',
    steps: 'Tap the Profile tab, then "My HMO" to link your health insurance and see your cover.',
    route: 'hmo',
    keywords: ['hmo', 'insurance', 'cover'],
  },
  {
    key: 'help',
    title: 'Help and support',
    steps: 'Tap the Profile tab, then "Help and support".',
    route: 'support',
    keywords: ['help', 'support', 'contact'],
  },
];

const MAMA_CARES: NavigationTopic[] = [
  {
    key: 'profile',
    title: 'Your profile',
    steps: 'On the Today tab, tap your photo at the top to open your profile. Your details, due date and emergency contacts are there.',
    route: 'profile',
    keywords: ['profile', 'account', 'details', 'due date', 'name', 'photo', 'settings', 'emergency contacts', 'contacts'],
  },
  {
    key: 'appointments',
    title: 'Appointments and calls',
    steps: 'Tap the Doctor tab, then "Book a call" to choose a time with your doctor. Your clinic check-ups are on the Pregnancy tab.',
    route: 'booking',
    keywords: ['appointment', 'appointments', 'book', 'booking', 'call', 'video', 'check-up', 'checkup', 'visit', 'antenatal'],
  },
  {
    key: 'care_team',
    title: 'Your care team',
    steps: 'Tap the Doctor tab to message your doctor or book a call.',
    route: 'doctor',
    keywords: ['care team', 'doctor', 'message', 'chat', 'my doctor'],
  },
  {
    key: 'records',
    title: 'Your records',
    steps: 'Tap the Health tab to see your readings and your diary, and to add a new reading or log how you feel.',
    route: 'health',
    keywords: ['records', 'readings', 'blood pressure', 'weight', 'diary', 'log', 'symptoms', 'record'],
  },
  {
    key: 'tools',
    title: 'Tools',
    steps: 'On the Health tab you will find the kick counter and the contraction timer.',
    route: 'health',
    keywords: ['tools', 'kick counter', 'kick count', 'kick', 'kicks', 'count kicks', 'contraction timer', 'contractions', 'time contractions', 'timer', 'counter'],
  },
  {
    key: 'pregnancy',
    title: 'Your pregnancy plan',
    steps: 'Tap the Pregnancy tab for your week-by-week timeline, check-ups and birth preparation.',
    route: 'pregnancy',
    keywords: ['pregnancy', 'timeline', 'week', 'weeks', 'plan', 'birth prep', 'birth plan', 'hospital bag'],
  },
  {
    key: 'after_birth',
    title: 'After birth',
    steps: 'Tap the Pregnancy tab, then the "After birth" tile. It shows the postpartum and newborn tools that unlock after delivery; tap "Notify me" on any of them.',
    route: 'pregnancy',
    keywords: ['after birth', 'postnatal', 'post natal', 'postpartum', 'post partum', 'after delivery', 'newborn', 'breastfeeding', 'immunisation'],
  },
  {
    key: 'emergency',
    title: 'Emergency help',
    steps: 'The Help button is on every screen. Tap it for urgent help and emergency numbers.',
    route: 'help',
    keywords: ['emergency', 'urgent', 'help button', 'sos', 'emergency number'],
  },
  {
    key: 'subscription',
    title: 'Mama Cares Plus',
    steps: 'Tap the Doctor tab. If messaging and calls are locked, it shows the plan and the free trial.',
    route: 'doctor',
    keywords: ['plus', 'plan', 'subscription', 'trial', 'price', 'pay'],
  },
];

export const NAVIGATION: Record<AssistantApp, NavigationTopic[]> = {
  instant_doctor: INSTANT_DOCTOR,
  mama_cares: MAMA_CARES,
  web: INSTANT_DOCTOR,
};

/** The onboarding walk-through for Mama Cares, in order. */
export const MAMA_CARES_ONBOARDING = ['profile', 'appointments', 'records', 'tools', 'care_team', 'emergency'].map(
  (key) => MAMA_CARES.find((t) => t.key === key)!,
);

/** Best navigation topic for a question or topic word, or null. */
export function navigationFor(app: AssistantApp, query: string): NavigationTopic | null {
  const q = normalize(query);
  let best: { topic: NavigationTopic; score: number } | null = null;
  for (const topic of NAVIGATION[app]) {
    let score = topic.key === q ? 10 : 0;
    for (const k of topic.keywords) if (new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q)) score += k.includes(' ') ? 3 : 2;
    if (score > 0 && (!best || score > best.score)) best = { topic, score };
  }
  return best?.topic ?? null;
}
