import type { AssistantAction, AssistantApp } from '../../db/schema/index.js';

/**
 * Every fixed thing the assistant says. These are rules, not model output, so
 * they are the same every time. Changing any of them needs the owner's
 * approval (see CHANGES.md, "Owner decisions").
 */

export const APP_NAMES: Record<AssistantApp, string> = {
  instant_doctor: 'Instant Doctor',
  mama_cares: 'Mama Cares',
  web: 'Instant Doctor',
};

/** Nigeria's emergency number. */
export const EMERGENCY_NUMBER = '112';

/** The health refusal, word for word as the brief gives it (only the app name changes in Mama Cares). */
export const healthRefusal = (app: AssistantApp) =>
  `I can only help with the ${APP_NAMES[app]} app. For questions about your health, you can book a consultation with a doctor, and I can show you how.`;

export const healthRefusalActions = (): AssistantAction[] => [{ type: 'book', label: 'Show me how to book' }];

export const EMERGENCY_TEXT =
  `This could be an emergency. Call ${EMERGENCY_NUMBER} now (or your local emergency number) and go to the nearest hospital straight away. ` +
  "Please don't wait for a reply here. If you'd like, I can also get a person from our team to contact you.";

export const emergencyActions = (): AssistantAction[] => [
  { type: 'call_emergency', label: `Call ${EMERGENCY_NUMBER}`, value: EMERGENCY_NUMBER },
  { type: 'handoff', label: 'Get a person from our team' },
];

export const HANDOFF_TEXT =
  "I've asked a person from our team to join this chat. They'll reply here, usually during working hours. You can keep writing in the meantime.";

export const DISTRESS_TEXT =
  "I'm sorry this has been hard. I've asked a person from our team to join this chat, and they'll reply here.";

export const OPT_OUT_TEXT =
  "Done. I won't send you any more messages unless you write to me first. You can still open this chat any time.";

export const DAILY_LIMIT_TEXT =
  "You've reached today's limit for the assistant. You can read the help articles below, or ask for a person from our team.";

export const FALLBACK_TEXT =
  "I couldn't find an answer to that. Here are some help articles that might help, or you can ask for a person from our team, or tell us what went wrong.";

export const THANKS_TEXT = "You're welcome. Is there anything else I can help you find?";
export const THANKS_WAITING_TEXT = "You're welcome. A person from our team will reply here, so keep an eye on this chat.";

export const GREETING_TEXT: Record<AssistantApp, string> = {
  instant_doctor:
    "Hi, I'm the Instant Doctor assistant, an automated helper. I can show you how the app works: booking a doctor, payments, your results and prescriptions. What would you like to do?",
  mama_cares:
    "Hi, I'm the Mama Cares assistant, an automated helper. I can show you around the app: your profile, appointments, records, tools, your care team and where emergency help is. What would you like to find?",
  web: "Hi, I'm the Instant Doctor assistant, an automated helper. Ask me how Instant Doctor works.",
};

/** Proactive messages carry this label so nobody mistakes them for a person. */
export const AUTOMATED_LABEL = 'Automated assistant';

/** Mama Cares: the one proactive message, a check-in a day or more after joining. */
export const MAMA_CARES_CHECK_IN =
  "Hi, I'm the Mama Cares assistant, an automated helper. Quick check: is anything in the app hard to find or hard to use? Tell us, and the team will look at it. If you'd rather talk to a person, they can join this chat.";
export const checkInActions = (): AssistantAction[] => [
  { type: 'feedback', label: "Tell us what's hard" },
  { type: 'handoff', label: 'Talk to a person' },
];

export const fallbackActions = (): AssistantAction[] => [
  { type: 'handoff', label: 'Talk to a person' },
  { type: 'feedback', label: 'Tell us what went wrong' },
];

/** After someone sends the feedback form from the chat. */
export const FEEDBACK_THANKS_TEXT = 'Thank you. The team has your answer and reads every one.';
export const FEEDBACK_THANKS_PERSON_TEXT =
  "Thank you. The team has your answer and reads every one. If you'd like a person to reply here, tap Talk to a person.";

/** How a feedback answer reads in the chat, so the assistant and the team see it in context. */
export const FEEDBACK_REASON_TEXT: Record<string, string> = {
  hard_to_use: 'Something is hard to use',
  did_not_understand: "I don't understand part of the app",
  technical_problem: "Something isn't working",
  price: 'The price',
  no_doctor_available: 'No doctor was available',
  for_someone_else: "It's for someone else",
  just_exploring: 'Just exploring',
  other: 'Something else',
};
