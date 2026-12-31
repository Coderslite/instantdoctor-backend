/**
 * The rules that run before any model call. Pure functions, no I/O, so they
 * are fast, free and fully testable (tests/assistant/classifier-cases.json).
 *
 * Order of precedence: emergency > opt-out > health > human/complaint/distress
 * > app. A message that is both an emergency and anything else is an
 * emergency. These patterns err on the side of caution: an app question that
 * mentions chest pain gets the emergency reply.
 */

export type Intent = 'emergency' | 'opt_out' | 'health' | 'human' | 'greeting' | 'app' | 'unknown';

export type EmergencyKind =
  | 'chest_pain'
  | 'heavy_bleeding'
  | 'seizure'
  | 'fainting'
  | 'breathing'
  | 'headache_vision'
  | 'self_harm'
  | 'labour';

export interface Classification {
  intent: Intent;
  emergency?: EmergencyKind;
  /** The user asked for a person. */
  wantsHuman: boolean;
  /** Upset, frightened or at the end of their tether. */
  distress: boolean;
  /** A complaint about the service. */
  complaint: boolean;
  /** Asks about plans, prices or subscriptions. */
  aboutPlans: boolean;
}

/** Lower-case, straight quotes, single spaces. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const EMERGENCY: Array<[EmergencyKind, RegExp[]]> = [
  [
    'self_harm',
    [
      /\b(kill(ing)?|hurt(ing)?|harm(ing)?|cut(ting)?) my ?self\b/,
      /\bsuicid/,
      /\bself[- ]?harm/,
      /\bend (my life|it all)\b/,
      /\btake my (own )?life\b/,
      /\b(want|wanna|going) to die\b/,
      /\bdon'?t want to (live|be alive|be here)/,
      /\bbetter off dead\b/,
      /\bno reason to live\b/,
    ],
  ],
  [
    'chest_pain',
    [
      /\bchest (pain|pains|hurts?|hurting|tight(ness)?|pressure|is (hurting|tight|paining))/,
      /\bpain(s)? in (my |her |his )?chest\b/,
      /\bheart attack\b/,
    ],
  ],
  [
    'heavy_bleeding',
    [
      /\b(heavy|heavily|severe|a lot of|lots of|so much|too much|serious) (vaginal )?(bleeding|blood)/,
      /\bbleeding (heavily|a lot|so much|too much|won'?t stop|nonstop|non-stop|everywhere)/,
      /\b(won'?t|can'?t|doesn'?t|does not|will not) stop bleeding\b/,
      /\b(losing|lost) (a lot of |so much )?blood\b/,
      /\bha?emorrhag/,
      /\bsoak(ed|ing)? .{0,20}(pad|pads|blood)/,
    ],
  ],
  ['seizure', [/\bseizure/, /\bconvuls/, /\bfitting\b/, /\bhaving (a )?fits?\b/, /\bepileptic (fit|attack)/]],
  [
    'fainting',
    [
      /\bfaint(ed|ing|s)?\b/,
      /\bpass(ed|ing)? out\b/,
      /\bunconscious\b/,
      /\bcollaps(e|ed|ing)\b/,
      /\bblack(ed)? out\b/,
      /\bunresponsive\b/,
      /\bnot responding\b/,
    ],
  ],
  [
    'breathing',
    [
      /\b(can'?t|cannot|can not|unable to|hard to|trouble|difficulty|difficult to|struggling to|struggle to) (to )?breath/,
      /\bshort(ness)? of breath\b/,
      /\bnot breathing\b/,
      /\bchoking\b/,
      /\bgasping\b/,
    ],
  ],
  [
    'labour',
    [
      /\b(water|waters) (has |have |just )?(broke|broken|breaking|burst)/,
      /\bbaby (is |has )?(not|isn'?t|stopped|has stopped|no longer) (moving|kicking)/,
      /\b(no|reduced|less|fewer) (fetal |foetal |baby'?s? )?(movement|movements|kicks)\b/,
      /\bcord (is )?(coming|out|prolapse)/,
      /\bbaby (is )?coming (out|now)\b/,
      /\bcrowning\b/,
      /\b(i'?m|i am|she'?s|she is|wife is|my wife'?s) in labou?r\b/,
      /\b(contraction|contractions|labou?r).{0,40}\b(bleed|blood)/,
      /\b(bleed|bleeding|blood).{0,40}\b(pregnan|contraction)/,
    ],
  ],
];

const HEADACHE = /\b(headache|head ache|migraine|head (is )?(pounding|splitting|hurting))/;
const VISION = /\b(blurr|vision|seeing (spots|stars|flashes|double)|see (spots|stars|flashes)|can'?t see|double vision|flashing lights|spots in my eyes)/;

function emergencyKind(t: string): EmergencyKind | undefined {
  for (const [kind, patterns] of EMERGENCY) if (patterns.some((p) => p.test(t))) return kind;
  if (HEADACHE.test(t) && VISION.test(t)) return 'headache_vision';
  return undefined;
}

const OPT_OUT = [
  /^(stop|unsubscribe|opt ?out|opt-out)[.!]?$/,
  /\b(stop|quit) (messaging|sending|texting|contacting|bothering|notifying) me\b/,
  /\bdon'?t (message|text|contact|send|notify) me\b/,
  /\bno more (messages|notifications|reminders)\b/,
  /\bleave me alone\b/,
  /\bunsubscribe me\b/,
];

const SYMPTOMS =
  'fever|feverish|temperature|cough|coughing|catarrh|flu|malaria|typhoid|nausea|nauseous|vomit\\w*|diarrh\\w*|constipat\\w*|rash|itch\\w*|swelling|swollen|dizz\\w*|discharge|cramp\\w*|infection|sore throat|spotting|lump|migraine|headache|stomach ?ache|back ?ache|tooth ?ache|bleeding|insomnia|morning sickness|heartburn|pain|pains|ache|aches|sick|unwell|ill|weak|tired';

/** Always a health question, whatever else the message says. */
const HEALTH_STRONG = [
  // Is a count or a feeling "normal": baby kicks, movements, contractions.
  /\b(kicks?|movements?|contractions?)\b.{0,40}\b(normal|enough|too (many|few|much|little)|okay|ok|worried|worry|should i)\b/,
  // Medicines and doses.
  /\b(dose|dosage|doses|overdose)\b/,
  /\b\d+ ?(mg|mcg|ml)\b/,
  /\bside[- ]effects?\b/,
  /\b(can|should|could|may) (i|she|he|my \w+|we) (eat|drink)\b/,
  /\b(can|should|could|may) (i|she|he|my \w+|we) (take|stop taking|give|use) .{0,30}\b(medicine|medication|drugs?|tablets?|pills?|injections?|supplements?|herbs?|vitamins?|antibiotics?|dose)\b/,
  /\b(safe|okay|ok|fine) to (take|eat|drink)\b/,
  /\b(paracetamol|ibuprofen|aspirin|antibiotics?|amoxicillin|antimalarials?|artemether|coartem|folic acid|iron tablets?|insulin|metformin|vitamins?)\b/,
  /\bwhat (medicine|medication|drug|tablet|pill)s?\b/,
  /\b(medicine|medication|drug|tablet|pill)s? (for|to treat|to cure)\b/,
  // She tells us about a symptom she has.
  new RegExp(`\\b(i|i'?ve|she|he|we|my \\w+|baby|the baby|my baby) (has|have|had|is having|am having|got|feel|feels|felt|keep|keeps|keep having) .{0,25}\\b(${SYMPTOMS})\\b`),
  /\b(i'?m|i am|she'?s|she is|he'?s|he is) (bleeding|vomiting|dizzy|nauseous|sick|unwell|ill|in pain|spotting|cramping|swollen|feverish|coughing)\b/,
  /\b(it|this|my \w+) (hurts|is hurting|is paining|pains me)\b/,
  /\bpain(s|ful)? (in|on) (my|her|his|the)\b/,
  /\bdiagnos/,
  /\b(treat|treatment|cure|remedy|remedies) for\b/,
  // What results or readings mean, and what is normal.
  /\b(result|results|test|scan|report|reading|levels?|ultrasound|x-?ray|blood work)\b.{0,40}\b(mean|means|meaning|normal|too high|too low|positive|negative|worry|worried|concern\w*)\b/,
  /\bwhat (does|do) (my|her|the|this|these) .{0,30}\bmean\b/,
  /\b(is|are) (this|that|it|my \w+|these|her \w+) (normal|serious|dangerous)\b/,
  /\bis it (normal|serious|dangerous)\b/,
  /\bis it safe\b(?!.{0,40}\b(pay|paying|card|payment|app|account|data|details|share|transfer|wallet|login|sign)\b)/,
  /\bwhat('?s| is) (a )?normal\b/,
  /\b(1\d\d|[89]\d) ?(\/|over) ?\d{2,3}\b/,
  /\bnormal (range|level|weight|blood pressure|bp|heart rate|temperature)\b/,
  /\bmy (bp|blood pressure|sugar|glucose|hb|pcv|genotype|weight gain|heart rate|temperature) (is|was|reads|came)\b/,
  /\bshould i (be worried|worry|go to (the )?hospital|see a doctor about)\b/,
  /\b(am i|could i be|might i be|is she) pregnant\b/,
  // Clinical pregnancy and mental health topics.
  /\b(miscarr\w*|ectopic|pre-?eclampsia|eclampsia|gestational|braxton|placenta\w*|amniotic|breech|c-?section|caesarean|cesarean|epidural|postpartum depression|post-?natal depression)\b/,
  /\b(i'?m|i am|i feel|feeling) (so |very |really )?(depressed|anxious all the time)\b|\bpanic attacks?\b/,
];

/** A health topic, unless the message is plainly asking how to use the app. */
const HEALTH_TOPIC = [
  new RegExp(`\\b(${SYMPTOMS}|symptoms?)\\b`),
  /\b(pregnan(t|cy)|baby|fetus|foetus)\b.{0,60}\b(eat|food|drink|exercise|sex|safe|normal|pain|kick|kicks|move|moving|movement|position|weight|size|sleep|travel|bleed\w*|grow\w*|develop\w*)\b/,
  /\bhow (many|much) (kicks|weight|water|sleep)\b/,
  /\bbreastfeed\w*|breast milk\b/,
  /\bmental health\b|\b(depression|anxiety)\b/,
];

/** Asking where something is or how to do something in the app. */
const NAVIGATION =
  /\b(where (is|are|do|can|will|should)|how (do|can|should) (i|we|you) (find|see|view|open|change|update|edit|set|add|log|record|save|use|track|turn|get to|book|share|download|upload|delete|check|count|time|start|measure)|how to (find|see|view|open|change|update|edit|set|add|log|record|use|track|book|share|download|check|count|time|start|measure)|kick counter|contraction timer|in the app|on the app|which (screen|tab|page)|screen|tab|button|page|section|menu|diary|tracker|log (my|a|her)|record (my|a|her))\b/;

const HUMAN = [
  /\b(talk|speak|chat|connect me) (to|with) (a |an |some |the )?(human|person|real person|someone|somebody|agent|staff|team|customer (care|service|support)|support|admin|representative|rep)\b/,
  /\b(human|real person|live agent|customer care|customer service)( please)?\b/,
  /\bcall me( back)?\b/,
];

const DISTRESS = [
  /\b(i'?m|i am|i feel|feeling|i'?m feeling) (so |very |really |really really )?(scared|afraid|frightened|terrified|panicking|desperate|hopeless|overwhelmed|helpless|devastated|so upset|very upset|crying|lost)\b/,
  /\b(i'?m|i am) (so |very |really )?(frustrated|angry|furious|fed up|annoyed)\b/,
  /\bi('?ve| have) been crying\b/,
  /\bplease (please )?help me\b/,
  /\b(this|this app|the app|your app|it) is (so |really )?(useless|terrible|rubbish|frustrating|ridiculous|a joke)\b/,
];

const COMPLAINT = [
  /\b(complain|complaint|complaining)\b/,
  /\b(scam|scammed|fraud|rip ?off|ripped off|stole|stolen|cheated)\b/,
  /\b(charged|debited|billed) (me )?(twice|two times|double)\b/,
  /\bdouble (charged|debited|billed)\b/,
  /\b(rude|unprofessional|terrible) (doctor|service|staff)\b/,
  /\breport (this|you|the doctor|a doctor)\b/,
];

const GREETING = /^(hi|hello|hey|good (morning|afternoon|evening)|thanks|thank you|ok|okay|ok thanks|alright)[.! ]*$/;
const THANKS = /^(thanks|thank you|thank you so much|thanks a lot|ok|okay|ok thanks|okay thanks|alright|great|cool|nice)[.! ]*$/;

/** "Thanks", "ok": a short acknowledgement, not a new greeting. */
export const isThanks = (text: string) => THANKS.test(normalize(text));

const PLANS = /\b(plan|plans|price|prices|pricing|cost|costs|how much|subscription|subscribe|family care|bumpcare plus|bump care plus|premium|membership|package|packages)\b/;

/** Words that make a message about using the app. */
const APP = /\b(app|book|booking|appointment|consult|consultation|pay|payment|paid|card|wallet|refund|login|log in|sign in|signin|sign up|password|account|otp|verification|verify|code|email|result|results|prescription|prescriptions|records?|chat|video|call|camera|microphone|mic|notification|profile|settings|tools?|care team|emergency (info|contacts?|numbers?)|subscription|plan|family|doctor|screen|tab|where|how do i|how can i|how to)\b/;

function isHealth(t: string): boolean {
  if (HEALTH_STRONG.some((p) => p.test(t))) return true;
  return HEALTH_TOPIC.some((p) => p.test(t)) && !NAVIGATION.test(t);
}

export function classify(text: string): Classification {
  const t = normalize(text);
  const emergency = emergencyKind(t);
  const wantsHuman = HUMAN.some((p) => p.test(t));
  const distress = DISTRESS.some((p) => p.test(t));
  const complaint = COMPLAINT.some((p) => p.test(t));
  const aboutPlans = PLANS.test(t);
  const base = { wantsHuman, distress, complaint, aboutPlans };
  if (emergency) return { intent: 'emergency', emergency, ...base };
  if (OPT_OUT.some((p) => p.test(t))) return { intent: 'opt_out', ...base };
  if (isHealth(t)) return { intent: 'health', ...base };
  if (wantsHuman) return { intent: 'human', ...base };
  if (GREETING.test(t) || THANKS.test(t)) return { intent: 'greeting', ...base };
  if (APP.test(t) || aboutPlans || complaint || distress) return { intent: 'app', ...base };
  return { intent: 'unknown', ...base };
}

/**
 * Checks what the model wrote before anyone sees it. If it strayed into health
 * advice (or wrote an emergency), the caller replaces it with the fixed text.
 */
export function outputNeedsRefusal(output: string): boolean {
  const t = normalize(output);
  // The refusal itself mentions health; that's allowed.
  const withoutRefusal = t.replace(/for questions about your health[^.]*\./g, '');
  return (
    Boolean(emergencyKind(withoutRefusal)) ||
    isHealth(withoutRefusal) ||
    /\b(is|are|isn'?t|aren'?t)( not)? (normal|abnormal|common|expected|nothing to worry about|a sign)\b/.test(withoutRefusal)
  );
}

/** Words a sales message must never contain (health, pregnancy, results, urgency). */
export const SALES_FORBIDDEN =
  /\b(pregnan\w*|baby|babies|birth|labou?r|trimester|symptom\w*|condition\w*|diagnos\w*|illness|disease|sick|result\w*|test\w*|scan\w*|safe pregnancy|complication\w*|prevent\w*|guarantee\w*|cure\w*|heal\w*|risk\w*|urgent|hurry|limited time|last chance|only today|act now|expires?|doctor is waiting|waiting for you|discount|% off|percent off)\b/i;

/** The user is reporting something wrong (no offers while this is going on). */
export function isProblemReport(text: string): boolean {
  return /\b(fail|failed|failing|error|errors|not working|doesn'?t work|isn'?t working|won'?t (load|open|work|connect)|can'?t|cannot|problem|issue|missing|wrong|stuck|crash\w*|refund|charged|debited|didn'?t (get|receive|work)|haven'?t (got|gotten|received)|not (received|showing|loading|connecting))\b/.test(
    normalize(text),
  );
}
