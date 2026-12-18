/**
 * ════════════════════════════════════════════════════════════════════════════
 *  PENDING CLINICAL SIGN-OFF
 * ════════════════════════════════════════════════════════════════════════════
 * Every clinical number and every patient-facing alert sentence used by Mama Cares
 * is in this one file. NONE of it has been reviewed by a clinician. The values
 * are placeholders taken from what the Mama Cares prototype already showed, or
 * from widely published guidance named beside each value. They must be confirmed
 * or replaced by a named, qualified obstetric clinician before launch.
 *
 * The API serves these values to Mama Cares (GET /maternal/config), so the app
 * and the alerts use the same numbers. Every alert records `signOff` in its
 * `details`, so alerts raised before sign-off can be found later.
 *
 * Alerts only ask a doctor to review. They never state a diagnosis.
 * ════════════════════════════════════════════════════════════════════════════
 */

/** Set `status: 'approved'` with reviewer and date only after a real clinical review. */
export const CLINICAL_SIGN_OFF = {
  status: 'pending' as 'pending' | 'approved',
  reviewedBy: null as string | null,
  reviewedAt: null as string | null,
};

export const MATERNAL_THRESHOLDS = {
  /**
   * PENDING CLINICAL SIGN-OFF
   * attention: 140/90 is the level the Mama Cares prototype already flagged as "high".
   * urgent: 160/110 is the commonly published "severe range". Either systolic OR diastolic triggers.
   */
  bloodPressure: {
    attention: { systolic: 140, diastolic: 90 },
    urgent: { systolic: 160, diastolic: 110 },
  },
  /**
   * PENDING CLINICAL SIGN-OFF
   * Rapid weight gain: attention when the gain since a weight measured 4–10 days
   * earlier is at least this many kg per week (pro-rata).
   */
  weightGain: {
    attentionKgPerWeek: 2,
    compareWithinDays: { min: 4, max: 10 },
  },
  /**
   * PENDING CLINICAL SIGN-OFF
   * Fewer than `minimumCount` movements over a session of at least `windowMinutes`,
   * from `fromWeek`, raises an URGENT alert.
   * NOTE FOR THE REVIEWER: the Mama Cares kick-counter copy says "what matters is
   * any change from your normal — not a target number". A fixed count may conflict
   * with that guidance. Decide whether to keep a count threshold at all.
   */
  fetalMovement: {
    minimumCount: 10,
    windowMinutes: 120,
    fromWeek: 28,
  },
  /**
   * PENDING CLINICAL SIGN-OFF
   * 7.8 mmol/L is the level the Mama Cares prototype already flagged as "high" (any reading).
   */
  glucose: {
    attentionMmol: 7.8,
  },
} as const;

/** PENDING CLINICAL SIGN-OFF. Naegele's rule: due date = first day of last period + 280 days. */
export const PREGNANCY_LENGTH_DAYS = 280;

/**
 * PENDING CLINICAL SIGN-OFF
 * Antenatal contact weeks. Placeholder: the WHO 2016 "eight contacts" model
 * (12, 20, 26, 30, 34, 36, 38, 40). Local practice (e.g. Nigerian national
 * guidance) may differ.
 */
export const ANTENATAL_SCHEDULE_WEEKS = [12, 20, 26, 30, 34, 36, 38, 40] as const;

/** Post-delivery checks the owner asked for: one week and six weeks after delivery. Timing PENDING CLINICAL SIGN-OFF. */
export const POSTPARTUM_CHECKS = [
  { kind: 'postpartum_1_week', label: 'Postnatal check · 1 week', days: 7 },
  { kind: 'postpartum_6_week', label: 'Postnatal check · 6 weeks', days: 42 },
] as const;

/** PENDING CLINICAL SIGN-OFF. Patient- and doctor-facing alert wording: neutral, never a diagnosis. */
export const ALERT_MESSAGES = {
  blood_pressure: 'Blood pressure reading is above the level set for doctor review.',
  weight_gain: 'Weight has gone up faster than the level set for doctor review.',
  fetal_movement: 'Fewer baby movements were counted than the level set for doctor review.',
  glucose: 'Blood sugar reading is above the level set for doctor review.',
  red_flag: 'Symptoms were reported that need a doctor to review.',
} as const;

export type AlertKind = keyof typeof ALERT_MESSAGES;
