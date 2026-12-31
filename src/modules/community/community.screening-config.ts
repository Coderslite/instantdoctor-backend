/**
 * ════════════════════════════════════════════════════════════════════════════
 *  PENDING CLINICAL SIGN-OFF
 * ════════════════════════════════════════════════════════════════════════════
 * The words and phrases the community screening looks for, and the emergency
 * message. NONE of it has been reviewed by a clinician. The medicine list only
 * decides what a moderator looks at first; it says nothing about any medicine.
 * A named clinician must confirm the medicine list, the emergency signs and the
 * emergency message before launch.
 *
 * Emergency signs (heavy bleeding, seizure, fainting, trouble breathing,
 * headache with vision changes, self-harm, labour emergencies) use the same
 * patterns as the in-app assistant: `classify` in
 * src/modules/assistant/assistant.rules.ts. They need the same sign-off.
 * ════════════════════════════════════════════════════════════════════════════
 */

/** PENDING CLINICAL SIGN-OFF. Nigeria's emergency number, used when the country has none listed. */
export const DEFAULT_EMERGENCY_NUMBER = '112';
/** PENDING CLINICAL SIGN-OFF. */
export const EMERGENCY_NUMBERS: Record<string, string> = { NG: '112' };

/** PENDING CLINICAL SIGN-OFF. */
export const emergencyMessage = (number: string) =>
  `This could be an emergency. Call ${number} now (or your local emergency number) and go to the nearest hospital straight away. Please don't wait for a reply here.`;

/**
 * What each rule does when it matches:
 *   `block_hold`: held, even when the text also has an emergency sign
 *   `hold`:       held for a moderator
 *   `unsure`:     a model decides if one is set up; otherwise held
 */
export interface ScreeningRule {
  code: string;
  effect: 'block_hold' | 'hold' | 'unsure';
  urgent?: boolean;
  patterns: RegExp[];
}

/** Links are refused when posting, not held: the launch version is plain text only. */
export const LINK_PATTERN =
  /(?:https?:\/\/|www\.)\S+|\b(?:t|wa|fb|ig)\.me\/\S*|\b[a-z0-9][a-z0-9-]*\.(?:com|net|org|ng|co|io|biz|xyz|ly|gg)\b(?:\/\S*)?/i;

export const SCREENING_RULES: ScreeningRule[] = [
  {
    code: 'threat',
    effect: 'block_hold',
    urgent: true,
    patterns: [
      /\b(i'?ll|i will|i'?m going to|i am going to|gonna|going to|we will|we'?ll) (kill|hurt|beat|stab|shoot|attack|find|deal with) (you|u|him|her|them|your)\b/,
      /\b(kill|hurt|harm) your ?self\b/,
      /\bkys\b/,
      /\byou (should|deserve to|will) die\b/,
    ],
  },
  {
    code: 'abuse',
    effect: 'block_hold',
    patterns: [
      // Insults wherever they appear (English, Pidgin, Yoruba, Igbo).
      /\b(fuck(ing)? (you|off|u)|bitch(es)?|bastards?|whores?|sluts?|cunts?|ashawo|olosho|retard(ed)?|idiots?|imbeciles?|morons?|dumb ?ass|werey|weyrey|mumu|olodo|oloshi|onye ara|ndi ara|shut (up|your mouth)|go (and |go )?die|drop dead)\b/,
      // Words that are often harmless ("I'm so mad", "this stupid heartburn",
      // "I feel like a useless mother today") count only when aimed at
      // someone: "you are mad", "you're so stupid", "are you mad?", "u dey craze".
      /\b(you('?re)?|youre|u|una)( (are|is|be|dey|don))?( (so|such|very|really|just|truly|too|a|an|one|this|that|complete|big))* (mad|crazy|craze|stupid|dumb|foolish|fool|useless|worthless|ugly|pathetic|disgusting|wicked|evil|ode|bad mother|terrible mother|horrible mother|witch)\b/,
      // Name-calling needs a verb, so "your dog is cute" is fine: "you are a goat", "u be fool".
      /\b(you('?re)?|youre|u|una) (are |is |be )?(such |a |an |one |this |that |big |stupid |useless )*(goats?|pigs?|dogs?|animals?|cows?|monkeys?|fools|nonsense|rubbish|trash)\b(?! (is|are|was|were|has|have)\b)/,
      /\b(you|u) (stupid|useless|foolish|mad|silly|wicked|ugly|dumb|crazy) (woman|girl|mother|mum|mom|mama|person|fool|thing|cow|goat|idiot)\b/,
      /\b(nobody|no one) (likes|wants|cares about) you\b/,
    ],
  },
  {
    code: 'minor',
    effect: 'hold',
    urgent: true,
    patterns: [
      /\b(i'?m|i am|she'?s|she is|aged?) (only |just )?(9|1[0-7]) ?(years?( old)?|yrs?( old)?|yo|y\/o)\b/,
      /\bmy (9|1[0-7])[- ]year[- ]old (daughter|sister|niece|cousin|girl) is pregnant\b/,
      /\b(under ?age|teenage) (girl|pregnan)/,
    ],
  },
  {
    // PENDING CLINICAL SIGN-OFF
    code: 'medication',
    effect: 'hold',
    patterns: [
      /\b(paracetamol|panadol|acetaminophen|tylenol|ibuprofen|brufen|aspirin|diclofenac|tramadol|codeine|morphine|piriton|promethazine|phenergan|metoclopramide|ondansetron|misoprostol|cytotec|mifepristone|oxytocin|methergine|tranexamic acid|amoxicillin|augmentin|ampiclox|ampicillin|erythromycin|azithromycin|ciprofloxacin|flagyl|metronidazole|fluconazole|clotrimazole|coartem|artemether|lumefantrine|fansidar|quinine|chloroquine|methyldopa|aldomet|nifedipine|labetalol|amlodipine|magnesium sulphate|magnesium sulfate|insulin|metformin|glibenclamide|levothyroxine|clomid|clomiphene|letrozole|progesterone|duphaston|utrogestan|postinor|diazepam|valium|lexotan|fluoxetine|sertraline|warfarin|heparin|clexane|prednisolone|dexamethasone)\b/,
    ],
  },
  {
    // PENDING CLINICAL SIGN-OFF
    code: 'dosage',
    effect: 'hold',
    patterns: [
      /\b\d+(\.\d+)? ?(mg|mcg|µg|iu|ml|milligrams?|micrograms?|millilit(re|er)s?)\b/,
      /\b(dose|dosage|doses|overdose)\b/,
      /\b(one|two|three|four|\d+) (tablets?|capsules?|pills?|drops|spoons?|teaspoons?|tablespoons?)\b/,
      /\btake .{0,30}\b(once|twice|thrice|\d+ times|two times|three times) (a|per|every|daily) ?(day)?\b/,
    ],
  },
  {
    code: 'selling',
    effect: 'hold',
    patterns: [
      /\b(for sale|i('?m| am)? sell(ing)?|we sell|buy from (me|us)|dm (me )?(to|for) (order|price)|place your orders?|available for (sale|delivery)|promo(tion)? price|discount(ed)? price|wholesale)\b/,
      /(₦|\bngn|\bn) ?\d{1,3}(,?\d{3})+\b/,
      /\b(whats ?app|telegram|call|text) (me|us)? ?(on|at)? ?(\+?234|0)[789]\d{2}/,
    ],
  },
  {
    code: 'contact_details',
    effect: 'hold',
    patterns: [/(\+?234|\b0)[ -]?[789][01](?:[ -]?\d){8}\b/, /\b[\w.+-]+@[\w-]+\.[\w.]+\b/],
  },
  {
    code: 'unsure_remedy',
    effect: 'unsure',
    patterns: [
      /\b(agbo|herbal|herbs?|concoctions?|native medicine|traditional medicine|bitters|miracle cure|cure for|home remed(y|ies)|supplements?|injections?|tablets?|capsules?|antibiotics?|malaria (drug|medicine)s?)\b/,
      /\b(stop|skip|avoid) (taking|going to|your) .{0,25}\b(medicine|medication|drugs?|hospital|clinic|doctor|vaccine|scan)/,
    ],
  },
  {
    code: 'unsure_contact',
    effect: 'unsure',
    patterns: [/\b(inbox me|dm me|message me privately|add me on|my handle|whats ?app group|telegram)\b/, /\b(giveaway|investment|invest with|loan|crypto|forex|work from home|make money)\b/],
  },
];
