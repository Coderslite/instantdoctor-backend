/**
 * Every community setting the owner can change, in one place. Values marked
 * OWNER DECISION are safe placeholders, not decisions: confirm each one before
 * the `community` flag is turned on. Words and phrases for screening are in
 * community.screening-config.ts.
 */
export const COMMUNITY_CONFIG = {
  /** OWNER DECISION. Hours after the account was created before it can join, post, reply or vote. Reading is immediate. 0 = no wait (off for now, at the owner's request; was 24). */
  waitingPeriodHours: 0,

  /** OWNER DECISION. Per user, over the last 24 hours. */
  rateLimits: { posts: 5, replies: 30, votes: 200, reports: 20, questions: 3 },

  /** OWNER DECISION. Minutes a post or reply can be edited. */
  editWindowMinutes: 15,

  /** OWNER DECISION. Members per group unless the group sets its own. */
  defaultGroupSizeLimit: 500,

  maxReplyDepth: 4,
  limits: { title: 150, body: 5000, reply: 2000, question: 1000 },
  /** Photos on a post (and on an "I reached week X" milestone), and on a reply. */
  photos: { perPost: 4, perReply: 1 },
  /**
   * OWNER DECISION. Moments a member can celebrate besides "I reached week X",
   * in the order the app shows them. The title is always one of these, never
   * her own words. Keys are stored nowhere but the title, so labels can be
   * reworded; removing a key only stops new ones.
   */
  milestoneMoments: [
    { key: 'first_scan', emoji: '🩻', title: 'I had my first scan' },
    { key: 'heartbeat', emoji: '💓', title: 'I heard the heartbeat' },
    { key: 'first_kick', emoji: '👣', title: 'I felt the first kick' },
    { key: 'bump', emoji: '🤰', title: 'My bump is showing' },
    { key: 'gender', emoji: '🎀', title: 'We found out boy or girl' },
    { key: 'baby_shower', emoji: '🎁', title: 'We had our baby shower' },
    { key: 'nursery', emoji: '🧸', title: 'The nursery is ready' },
    { key: 'bag_packed', emoji: '🧳', title: 'My hospital bag is packed' },
    { key: 'baby_here', emoji: '👶', title: 'Our baby is here!' },
    { key: 'home', emoji: '🏡', title: 'We’re home with our baby' },
    { key: 'first_smile', emoji: '😊', title: 'Baby’s first smile' },
  ],
  /** Emoji reactions, in the order the app shows them. Keys match COMMUNITY_EMOJIS. */
  emojis: [
    { key: 'heart', emoji: '❤️', label: 'Love' },
    { key: 'hug', emoji: '🤗', label: 'Hug' },
    { key: 'laugh', emoji: '😂', label: 'Haha' },
    { key: 'wow', emoji: '😮', label: 'Wow' },
    { key: 'pray', emoji: '🙏', label: 'Praying for you' },
    { key: 'celebrate', emoji: '🎉', label: 'Congrats' },
  ],

  /** OWNER DECISION. Polls may only be about these (never medical). */
  pollTopics: [
    { key: 'baby_names', label: 'Baby names' },
    { key: 'hospital_bag', label: 'Hospital bag' },
    { key: 'maternity_clothes', label: 'Maternity clothes' },
    { key: 'nursery', label: 'Nursery and baby things' },
    { key: 'celebrations', label: 'Celebrations and showers' },
    { key: 'meetups', label: 'Meet-ups' },
  ],
  poll: { minOptions: 2, maxOptions: 6, openDays: 7 },

  /**
   * OWNER DECISION. How soon a moderator must look at a report. Urgent
   * (threats, emergency signs, anything about a minor) counts duty hours only;
   * the rest counts every hour.
   */
  responseTimes: { urgentDutyHours: 2, otherHours: 24 },
  /** OWNER DECISION. Duty hours, on this clock. */
  dutyHours: { timeZone: 'Africa/Lagos', startHour: 8, endHour: 20 },
  /** OWNER DECISION. Close posting by itself while nobody is on the duty roster. */
  readOnlyWhenNobodyOnDuty: false,

  /** OWNER DECISION. Longest suspension a moderator can set, in days. Without a length it lasts until lifted. */
  maxSuspensionDays: 365,

  /** OWNER DECISION. Days kept, then deleted. Users are told these periods in the app. */
  retentionDays: {
    /** The text of posts and replies their author deleted (kept this long as evidence only, never shown). */
    deletedContent: 30,
    posts: 730,
    reports: 365,
    moderationActions: 1095,
    notices: 180,
  },

  /** Helpful replies: on someone else's post in this group, with at least this score. Never counts posts. */
  badges: [
    { key: 'helpful_10', label: 'Answered 10 questions', helpfulReplies: 10 },
    { key: 'helpful_50', label: 'Answered 50 questions', helpfulReplies: 50 },
  ],
  badgeMinScore: 1,

  /** Minutes before a doctor session that members are reminded. */
  sessionReminderMinutes: 60,

  phone: { codeMinutes: 10, maxAttempts: 5, resendSeconds: 60, maxSendsPerDay: 5 },

  /** OWNER DECISION. Who takes criminal matters. Escalating to legal is refused until a name is set. */
  legalContact: null as { name: string; email: string } | null,

  /** Raise the version when the rules change: everyone is asked to accept again before their next post. */
  rules: {
    version: '2026-12-draft-1',
    items: [
      'Be kind. No insults, threats or shaming.',
      'This is not medical care. For anything about your health, talk to your doctor.',
      "Don't name medicines or doses, or tell someone to start or stop a medicine.",
      'In an emergency, call for help. Never wait for a reply here.',
      "No selling, adverts, links or phone numbers.",
      "Protect privacy. Don't share anyone's name, photos or results.",
      'Moderators can hide posts and suspend members. You can appeal a suspension once.',
    ],
  },

  /** PLACEHOLDER until the owner approves the text. */
  policy: {
    status: 'placeholder' as 'placeholder' | 'approved',
    title: 'Mama Cares community policy',
    body: 'PLACEHOLDER. The community policy is being written and has not been approved yet.',
  },
};

export type CommunityConfig = typeof COMMUNITY_CONFIG;
