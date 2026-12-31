import type { KnowledgeScope } from '../../db/schema/index.js';

/**
 * The product's help articles: how to use each part of BumpCare and the
 * Instant Doctor patient app, written from the apps' own screens and labels.
 * App how-to only: no health advice, no prices. Seeded as drafts by
 * scripts/seed-assistant-articles.ts; a person reviews each before it is
 * published live.
 */
export interface ProductArticle {
  slug: string;
  scope: KnowledgeScope;
  title: string;
  body: string;
  keywords: string[];
}

const mama = (slug: string, title: string, body: string, keywords: string[]): ProductArticle => ({
  slug: `mc-${slug}`,
  scope: 'mama_cares',
  title,
  body,
  keywords,
});
const doc = (slug: string, title: string, body: string, keywords: string[]): ProductArticle => ({
  slug: `id-${slug}`,
  scope: 'instant_doctor',
  title,
  body,
  keywords,
});

// ─── BumpCare ──────────────────────────────────────────────────────────────

const MAMA_CARES: ProductArticle[] = [
  mama(
    'features-overview',
    'BumpCare features at a glance',
    `BumpCare has four tabs at the bottom of the screen:
• Today: your week, what to do today, your next visit, tips and articles.
• Pregnancy: your checkups and to-dos week by week, birth preparation and the After birth section.
• Doctor: message your own obstetrician and book video or voice calls.
• Health: your readings, symptoms, medicines, documents, the baby kick counter and the contraction timer.
The red Help button at the top of every tab is for urgent help. The App help button next to it opens this chat. Your profile and settings open from your photo on the Today tab.`,
    ['features', 'what can the app do', 'what does the app have', 'what is in the app', 'tabs', 'overview', 'everything', 'menu', 'sections', 'services', 'offer', 'bumpcare', 'bump care'],
  ),
  mama(
    'after-birth',
    'After birth: postpartum and newborn care',
    `Yes. BumpCare has an After birth section for you and your newborn. To open it, tap the Pregnancy tab, then the "After birth" tile (next to Birth prep).
It shows what unlocks after delivery, with the same care team:
• Maternal recovery: daily recovery check-ins and your 1- and 6-week postnatal check reminders.
• Breastfeeding support: latch guides, feeding positions and video support from lactation specialists.
• Mood and wellbeing: gentle weekly check-ins with a clear path to support.
• Newborn feeding log: log feeds, nappies and sleep in one tap.
• Immunisation tracker: a digital record of your baby's vaccines with reminders before each visit.
• Paediatric follow-up: growth checks and access to paediatricians from the Instant Doctor network.
These tools unlock automatically after delivery. Tap "Notify me" on any of them and we will tell you when it is ready. Your birth plan also has a Postpartum support section.`,
    ['postnatal', 'post natal', 'postpartum', 'post partum', 'after birth', 'after delivery', 'after the baby is born', 'newborn', 'new born', 'breastfeeding', 'lactation', 'immunisation', 'vaccines', 'paediatrician', 'pediatrician', 'feeding log', 'nappies', 'recovery', 'postnatal features', 'postnatal care', 'baby care', 'notify me', 'mood'],
  ),
  mama(
    'today-tab',
    'The Today tab',
    `Today is the first tab. Start here each day. It shows:
• Your week: week and day of your pregnancy and the days to go. Tap it to open this week's guide.
• Health snapshot: your latest readings, with quick buttons to add a blood pressure reading or log your mood.
• Today's care: what to do today, one thing at a time. Tick each one off.
• Next visit: your next clinic visit or call with your doctor.
• Tip of the day and articles to read this week.
• The weekly timeline of key weeks up to your due date.
Pull down to refresh. The bell at the top opens your notifications.`,
    ['today', 'home', 'home screen', 'dashboard', 'main screen', 'daily', 'tasks', 'to do', 'tip of the day', 'snapshot', 'next visit', 'timeline'],
  ),
  mama(
    'weekly-guide',
    'Your weekly pregnancy guide',
    `Every week BumpCare gives you a new guide. On the Today tab, tap your week card ("Open this week's guide").
The Weekly guide shows your baby this week (size, length and weight), what this week means for you, and a link to read the full guide for that week. A new guide comes every week, on Today.
Articles to read this week are further down on Today. Tap one to read it.`,
    ['weekly guide', 'week by week', 'baby this week', 'baby size', 'baby growth', 'how big is my baby', 'week guide', 'articles', 'read', 'this week', 'what week am i'],
  ),
  mama(
    'notifications',
    'Notifications',
    `Tap the bell at the top of the Today tab to see your notifications. Tap "Mark all as read" to clear them.
To choose what we send you, open your profile (tap your photo on Today), then Settings, then Notifications. You can turn on or off appointment reminders, medication reminders, care-team messages and daily care tips. Quiet hours (10 PM to 7 AM) keep the app quiet at night; urgent alerts still come through.`,
    ['notifications', 'notification', 'alerts', 'bell', 'reminders', 'quiet hours', 'turn off notifications', 'mark as read', 'messages from app', 'too many notifications'],
  ),
  mama(
    'pregnancy-tab',
    'The Pregnancy tab: your checkups and to-dos',
    `Tap the Pregnancy tab (My Pregnancy) to see your checkups, tests and to-dos week by week.
• This week: what is due now.
• Coming up: your next clinic visits, tests and scans.
• Get ready for baby: the hospital bag and other preparation.
• Done: what you have finished.
Open an item to read why it matters, then tap "Mark as done", "Log this visit" to note what the clinic did, or "Ask my doctor".
At the bottom are two tiles: Birth prep (how ready you are) and After birth (you and your newborn).`,
    ['pregnancy tab', 'my pregnancy', 'care plan', 'checkups', 'check ups', 'antenatal visits', 'anc', 'to do', 'mark as done', 'log this visit', 'coming up', 'clinic visit', 'scan', 'tests'],
  ),
  mama(
    'birth-prep',
    'Birth preparation and your birth plan',
    `To open it, tap the Pregnancy tab, then the "Birth prep" tile. It shows how ready you are as a percentage.
It has checklists you tick off as you go:
• Hospital bag: things for you, your baby and your birth partner.
• Important documents: what to keep together in your bag.
• Transport plan: your main and back-up way to reach your facility.
• Support person: your birth partner and a back-up.
• Birth preferences: what you want to discuss with your care team.
• Emergency fund and Postpartum support.
Tap "Share birth plan" to send it to your clinic.`,
    ['birth prep', 'birth preparation', 'birth plan', 'hospital bag', 'bag', 'checklist', 'what to pack', 'delivery plan', 'transport', 'birth partner', 'support person', 'share birth plan', 'documents for delivery', 'emergency fund'],
  ),
  mama(
    'doctor-tab',
    'Your doctor and the Doctor tab',
    `Tap the Doctor tab to reach your own obstetrician from home. BumpCare gives you a doctor automatically; you do not need to choose one. If you do not see one yet, it says we are matching you with a doctor.
On the Doctor tab you can:
• Message your doctor: ask a question or send a result.
• Book a call: video or voice.
• See your next call and notes from past calls.
Keep your check-ups, scans and tests at your clinic; your doctor works alongside them.`,
    ['doctor', 'my doctor', 'obstetrician', 'care team', 'doctor tab', 'assigned doctor', 'who is my doctor', 'change doctor', 'matching', 'no doctor', 'talk to a doctor'],
  ),
  mama(
    'message-doctor',
    'Message your doctor',
    `Tap the Doctor tab, then "Message" with your doctor's name. Type your question and send.
Tap the attach button to share:
• Photo or Document, such as a result or a scan report.
• Symptom update, so your doctor sees how you feel.
• Share readings, which sends your latest readings from Health.
Files you share appear later in Health, under Documents. Chat is not for emergencies; for urgent help tap the red Help button.`,
    ['message', 'chat', 'text my doctor', 'send message', 'send a result', 'send photo', 'upload', 'attach', 'share readings', 'symptom update', 'messages', 'reply'],
  ),
  mama(
    'book-call',
    'Book a video or voice call',
    `Tap the Doctor tab, then "Book a call". Choose video or voice, pick a day and a free time, add a note for your doctor if you like, and tap "Book my call". Calls are included in BumpCare Plus.
You can add the call to your calendar from the confirmation screen. Your next call shows on the Doctor tab and on Today.
If no times are free this week, message your doctor to arrange one.`,
    ['book', 'booking', 'book a call', 'appointment', 'consultation', 'video call', 'voice call', 'schedule', 'free times', 'available times', 'add to calendar', 'video consultation'],
  ),
  mama(
    'manage-call',
    'Change or cancel a booked call',
    `On the Doctor tab, tap your next call to open it. Tap "Change the time" to pick another time, or "Cancel call" to cancel it.
A call that starts within the hour can no longer be moved. If something has changed, message your doctor.`,
    ['reschedule', 'change time', 'cancel', 'cancel call', 'cancel appointment', 'move appointment', 'change appointment', 'missed call', 'late'],
  ),
  mama(
    'joining-calls',
    'Joining a video or voice call',
    `When it is time, your doctor calls you in the app. You will see "Video call from your doctor" or "Voice call from your doctor"; tap to answer.
During the call you can turn the camera on or off, switch camera, mute, and switch to the earpiece.
If the call will not connect or your camera or microphone do not start, allow BumpCare to use the camera and microphone in your phone settings, check your internet connection, and try again. If it still fails, message your doctor or ask App help to reach a person.`,
    ['join call', 'answer call', 'video', 'camera', 'microphone', 'mic', 'sound', 'cannot hear', 'call not connecting', 'connection lost', 'earpiece', 'permissions', 'call failed'],
  ),
  mama(
    'consultation-notes',
    'Notes and summaries from your calls',
    `After a call, your doctor can send a consultation summary. Find it on the Doctor tab under "Notes from past calls". Tap a call to see what your doctor wrote and any follow-up.`,
    ['notes', 'summary', 'consultation summary', 'past calls', 'what the doctor said', 'follow up', 'history', 'previous consultations'],
  ),
  mama(
    'health-tab',
    'The Health tab: your records',
    `Tap the Health tab to see your readings, symptoms and records. Near the top are the Baby kicks and Contractions trackers. Under "My records" there are four parts:
• Vitals: blood pressure, weight and, if your doctor turned it on, glucose.
• Symptoms: your daily check-ins.
• Medicines: what you take, logging, and refill requests.
• Documents: files you and your doctor share.
Everything you add is saved to your record and included in your care summary, so your doctor can follow it.`,
    ['health tab', 'records', 'my records', 'readings', 'vitals', 'history', 'log', 'diary', 'health records', 'where are my readings'],
  ),
  mama(
    'log-reading',
    'Add a blood pressure, weight or glucose reading',
    `Tap the Health tab, choose Vitals, then "Add a reading". Pick the type, type in the numbers exactly as your monitor shows them (for blood pressure, the top and bottom numbers), and tap "Save reading".
You can also tap "Add BP" in the Health snapshot on Today. No monitor at home? Add the reading from your next clinic visit; readings from your clinic count too.
The app does not interpret your readings. If a reading worries you, message your doctor or tap Help.`,
    ['blood pressure', 'bp', 'weight', 'glucose', 'sugar', 'add reading', 'log reading', 'record reading', 'monitor', 'enter numbers', 'save reading', 'vitals'],
  ),
  mama(
    'daily-check-in',
    'Daily check-in: mood and symptoms',
    `Tap the Health tab, choose Symptoms, then "Daily check-in". Pick how you feel today, tick anything you have noticed and how strong it is, add a note if you like, and tap "Save check-in".
You can also tap "Log mood" on Today. Your recent check-ins are listed under Symptoms, and your doctor can see them.`,
    ['check in', 'check-in', 'daily check-in', 'mood', 'log mood', 'symptoms', 'how i feel', 'feelings', 'journal', 'diary'],
  ),
  mama(
    'medicines',
    'Medicines, reminders and refills',
    `Tap the Health tab, then Medicines. You will see the medicines on your record with how to take them as written by your doctor.
• Tap "Log" each time you take one, so you and your doctor can see it.
• Tap "Request a refill" to ask for more; you will see when it is ready.
To get reminders, open your profile, then Settings, then Notifications, and turn on medication reminders. Questions about a medicine itself go to your doctor in Messages.`,
    ['medicines', 'medication', 'medications', 'pills', 'tablets', 'refill', 'request refill', 'medication reminder', 'reminder', 'log medicine', 'prescription'],
  ),
  mama(
    'documents',
    'Documents, results and scans',
    `Tap the Health tab, then Documents. Files you and your doctor share in Messages appear here, such as scan reports, test results, your antenatal card or your birth plan.
Have a test result or scan? Send it to your doctor in Messages (tap the attach button, then Photo or Document) and it will be saved here.`,
    ['documents', 'files', 'results', 'test results', 'scan', 'scan report', 'lab result', 'upload result', 'antenatal card', 'reports', 'pdf'],
  ),
  mama(
    'kick-counter',
    'Baby kick counter',
    `To count your baby's movements, tap the Health tab, then "Baby kicks". You can also reach it from the red Help button ("Count baby movements").
Tap "Start session" when your baby is usually active, then tap the big button for each movement you feel. The counter shows the time it took to feel 10 movements.
"Your pattern" shows your last sessions so you can get to know what is usual for your baby. Read "About counting movements" on the screen for when to call. If you are worried about movements, do not wait: tap Help or contact your facility.`,
    ['kick counter', 'kick count', 'count kicks', 'kicks', 'baby kicks', 'movements', 'baby movements', 'fetal movement', 'counter', 'session', 'track kicks'],
  ),
  mama(
    'contraction-timer',
    'Contraction timer',
    `Tap the Health tab, then "Contractions". You can also reach it from the red Help button ("Time contractions").
Tap "Start contraction" when one begins and "Stop contraction" when it ends. The timer shows the average length, the average time apart and how many in the last hour, with a list of recent contractions.
The screen explains when to call your maternity unit ("When should I call?"). To clear the timings on this device, tap "Clear all".`,
    ['contraction timer', 'contractions', 'time contractions', 'timer', 'labour', 'labor', 'how far apart', 'duration', 'tightenings'],
  ),
  mama(
    'help-button',
    'The red Help button and urgent help',
    `The red Help button is at the top of every tab. Tap it if something feels wrong.
It shows:
• Call emergency services, with the number for your country.
• "I have a warning sign", a short checklist that helps you decide where to get care.
• Message your doctor, if it is not an emergency.
• Count baby movements and Time contractions.
From urgent help you can also get directions to your facility and share your care summary with the hospital. The Help screens are there to get you to care quickly.`,
    ['help button', 'emergency', 'urgent', 'sos', 'red button', 'warning signs', 'emergency number', 'call ambulance', 'directions', 'hospital', 'get help', 'i need help now'],
  ),
  mama(
    'care-summary',
    'Share your care summary',
    `Your care summary is a one-page snapshot of your pregnancy record for any clinician. To share it:
• Tap the Health tab, then the share icon at the top, or
• Open your profile, then "Share care summary", or
• From urgent help, tap "Share care summary" for the hospital.
To let your delivery hospital see your antenatal record, open your profile, then Privacy centre, and turn on "Share records with my facility".`,
    ['care summary', 'share summary', 'share records', 'send records', 'hospital records', 'one page', 'export', 'share with clinic', 'share with hospital', 'antenatal record'],
  ),
  mama(
    'profile',
    'Your profile and personal details',
    `On the Today tab, tap your photo at the top to open your profile. Under "My pregnancy" you will find:
• Personal details: name, contact and date of birth.
• Pregnancy details: due date, baby nickname, pregnancy history and health conditions.
• Care preferences, Emergency contacts, Country and Care facility.
To change your photo, tap it on the profile page. Some clinical details are confirmed by your care team and cannot be edited by you; message your doctor if one is wrong.`,
    ['profile', 'account', 'personal details', 'name', 'phone number', 'email', 'date of birth', 'photo', 'profile picture', 'edit profile', 'settings', 'my details'],
  ),
  mama(
    'due-date',
    'Change your due date or pregnancy week',
    `Open your profile (tap your photo on Today), then "Pregnancy details", then "Estimated due date". Pick the right date and save. Your week, weekly guide and checkups update to match.
You can also set a baby nickname there.`,
    ['due date', 'edd', 'wrong week', 'change week', 'pregnancy week', 'weeks pregnant', 'gestation', 'wrong due date', 'baby nickname', 'nickname'],
  ),
  mama(
    'emergency-contacts',
    'Emergency contacts',
    `Open your profile (tap your photo on Today), then "Emergency contacts". Tap "Add contact", enter the name, relationship and phone number, and save. You can mark one as primary.`,
    ['emergency contacts', 'emergency contact', 'next of kin', 'add contact', 'husband', 'partner', 'family contact', 'contact person'],
  ),
  mama(
    'facility-country',
    'Your care facility and country',
    `Open your profile, then "Care facility" to choose where you receive antenatal care and plan to give birth. It is used for directions and contact details in urgent help.
"Country" sets the emergency number shown on the urgent-help screens.`,
    ['facility', 'hospital', 'clinic', 'care facility', 'change hospital', 'country', 'emergency number', 'where i give birth', 'delivery hospital'],
  ),
  mama(
    'care-preferences',
    'Care preferences',
    `Open your profile, then "Care preferences". Choose your preferred consultation type and how your team should reach you: "Chat first, then call" or "Call first".`,
    ['care preferences', 'preferences', 'contact preference', 'call first', 'chat first', 'how to reach me', 'preferred consultation'],
  ),
  mama(
    'settings',
    'Settings: theme, language and notifications',
    `Open your profile (tap your photo on Today) and scroll to Settings:
• Notifications: choose which reminders and messages you get, and quiet hours.
• Dark mode and Match system theme.
• Language: English for now; more languages are coming soon.
• Privacy centre: sharing, security and your data.`,
    ['settings', 'dark mode', 'theme', 'light mode', 'language', 'pidgin', 'yoruba', 'igbo', 'hausa', 'french', 'change language'],
  ),
  mama(
    'privacy',
    'Privacy centre: your data, security and account deletion',
    `Open your profile, then "Privacy centre". There you can:
• Choose sharing: share records with your facility, and anonymised research.
• Turn on Biometric lock (Face ID or fingerprint) and see signed-in devices.
• Share your care summary or "Download my data" (PDF and a machine-readable copy).
• Read the privacy policy.
• "Delete my account".
To remove only your App help chats, open App help and choose "Delete my help chats".`,
    ['privacy', 'data', 'delete account', 'delete my account', 'download my data', 'export data', 'biometric', 'face id', 'fingerprint', 'security', 'privacy policy', 'research', 'close account'],
  ),
  mama(
    'subscription',
    'BumpCare Plus and the free week',
    `Help, your weekly guide, logging, the kick counter, the contraction timer and the red Help button are always free.
BumpCare Plus adds messaging and video and voice calls with your own doctor, who follows your readings. You can start with a free week ("Start my free week").
To see or manage your plan, open your profile and look under "Your plan": you can keep your plan or tap "Cancel plan". Plus is paid securely by card, renews each month and can be cancelled any time. The current price is shown in the app before you pay.`,
    ['plus', 'bumpcare plus', 'bump care plus', 'subscription', 'subscribe', 'plan', 'free trial', 'trial', 'free week', 'price', 'cost', 'how much', 'pay', 'payment', 'cancel plan', 'renew', 'is it free', 'membership'],
  ),
  mama(
    'getting-started',
    'Getting started guide and How BumpCare works',
    `New here? Open your profile, then "Help and guidance":
• "Getting started guide": six short steps, one after another, such as logging your first reading, meeting your doctor and knowing the warning signs.
• "How BumpCare works": what each tab is for.
You can close the guide and find it again in your profile any time.`,
    ['getting started', 'guide', 'tutorial', 'how it works', 'how bumpcare works', 'how bump care works', 'new user', 'start here', 'onboarding', 'walkthrough', 'how to use'],
  ),
  mama(
    'sign-in',
    'Signing in, creating an account and passwords',
    `Create an account with your email (we send a 5-digit code to confirm it), or continue with Google or Apple. Then set up your pregnancy: your due date or current week, any previous pregnancies, your care facility and an emergency contact.
Forgot your password? On the sign-in screen tap "Forgot password?", enter your email, then the code we send and a new password of 8 or more characters.
Did not get the code? Check your spam folder or tap "Send a new code".
BumpCare is for patients: doctor and staff accounts cannot sign in here.`,
    ['sign in', 'login', 'log in', 'sign up', 'create account', 'register', 'password', 'forgot password', 'reset password', 'code', 'otp', 'verification', 'google', 'apple', 'email'],
  ),
  mama(
    'app-help',
    'App help (this assistant) and reaching a person',
    `App help is an automated assistant for questions about using BumpCare. Tap the App help button at the top of any tab, or open your profile, then "App help".
It cannot answer health questions; for those, message your doctor or tap the red Help button.
Want a person from the BumpCare team? Ask App help to "talk to a person" and a team member joins the chat. Something hard to use? Choose "Tell us what's hard" to send feedback.`,
    ['app help', 'assistant', 'chatbot', 'bot', 'support', 'contact support', 'human', 'person', 'customer care', 'feedback', 'report a problem', 'complaint', 'team'],
  ),
  mama(
    'news-offers',
    'News and offers',
    `To choose whether we may show you occasional offers in the app, open your profile, then "News and offers". It never uses your health details. You can turn it off any time.`,
    ['news', 'offers', 'marketing', 'promotions', 'stop offers', 'consent'],
  ),
  mama(
    'by-instant-doctor',
    'BumpCare and Instant Doctor',
    `BumpCare is made by Instant Doctor. Your obstetrician comes from the Instant Doctor network of licensed doctors. BumpCare is a separate app made for pregnancy and after birth; your clinic visits stay the same.`,
    ['instant doctor', 'who made', 'company', 'about', 'who are you', 'licensed doctors', 'network'],
  ),
];

// ─── Instant Doctor (patient app) ────────────────────────────────────────────

const INSTANT_DOCTOR: ProductArticle[] = [
  doc(
    'features-overview',
    'Instant Doctor features at a glance',
    `With Instant Doctor you can:
• Talk to a licensed doctor by chat, video or voice, and see your appointments.
• Get digital prescriptions, and have medicines delivered from pharmacies near you.
• Upload lab results and get a doctor's interpretation.
• Track medicines with reminders, and keep blood pressure and blood sugar readings in My Care Place.
• Care for your family from one phone.
• Use your HMO cover, read health tips and invite friends with referrals.
The tabs at the bottom are Home, Appointments, Orders and Profile.`,
    ['features', 'what can the app do', 'what does the app have', 'what is in the app', 'services', 'overview', 'tabs', 'menu', 'instant doctor', 'offer'],
  ),
  doc(
    'book-consultation',
    'Book a consultation with a doctor',
    `On Home, tap "Talk to a doctor" or "Book now" (or pick a specialty). Then:
1. Choose care: pick the consultation type that fits.
2. Describe how you feel, or tap a common reason.
3. Add your health details so the doctor can prepare.
4. Choose a time from the available times.
5. Confirm the details and pay to confirm the booking.
Your appointment then shows in the Appointments tab. If it says "Doctor assignment pending", a doctor is being assigned.`,
    ['book', 'booking', 'consultation', 'consult', 'appointment', 'see a doctor', 'talk to a doctor', 'book a doctor', 'new appointment', 'schedule', 'specialist', 'how to book'],
  ),
  doc(
    'find-doctor',
    'Find a doctor or a specialty',
    `On Home, scroll the row of specialties and tap one, or open "Find your doctor" and search by name or specialty.
Open a doctor to see their experience, languages, speciality and patient reviews, then tap "Book consultation". "Available now" shows doctors who are online.`,
    ['find doctor', 'search doctor', 'specialty', 'speciality', 'specialist', 'doctor profile', 'reviews', 'available now', 'online doctors', 'choose doctor', 'cardiology', 'pediatrics', 'dermatology', 'gynecology', 'mental health'],
  ),
  doc(
    'appointments',
    'Your appointments',
    `Tap the Appointments tab at the bottom to see upcoming and completed consultations. Open one to see its time, chat with your doctor or join the call.
If an appointment shows "Complete payment", tap it to finish paying. You can delete an appointment you no longer need from its page.
Appointment reminders come as notifications before your consultation.`,
    ['appointments', 'appointment', 'my appointments', 'upcoming', 'completed', 'missing appointment', 'where is my appointment', 'delete appointment', 'appointment reminder', 'pending'],
  ),
  doc(
    'chat-doctor',
    'Chat with your doctor',
    `Open the appointment in the Appointments tab, then the chat. You can send messages, photos and documents.
• "Appointment is yet to commence": chat opens at your appointment time.
• "Complete payment to chat": finish payment first.
• "Messaging opens when your follow-up slot is active": your follow-up has a set time.
After the consultation you can rate it and tell us how it went.`,
    ['chat', 'message', 'message doctor', 'chat with doctor', 'send photo', 'attachment', 'cannot chat', 'chat not opening', 'follow up', 'rate', 'review', 'feedback'],
  ),
  doc(
    'video-voice-calls',
    'Video and voice calls with your doctor',
    `Calls start from the appointment chat. Tap the video or voice call button, or answer when your doctor calls you ("Incoming video call" or "Incoming voice call").
During a call you can turn the camera on or off, switch camera, mute, and use the earpiece.
If the call will not connect or the camera or microphone do not start, allow Instant Doctor to use them in your phone settings, check your internet, and try again. "You cannot make a call with this package" means your consultation type is chat only.`,
    ['video', 'video call', 'voice call', 'audio call', 'call', 'camera', 'microphone', 'mic', 'sound', 'cannot hear', 'call not connecting', 'join call', 'permissions'],
  ),
  doc(
    'payments',
    'Paying for a consultation, order or lab review',
    `At checkout you can pay:
• By card: Visa, Mastercard and others, plus Apple Pay or Google Pay where available.
• Local payment: USSD, card or transfer.
• Bank transfer: transfer exactly the amount shown to the account given. That account is for this payment only and expires when the timer ends. Your payment is confirmed automatically once the money arrives; you can leave the screen.
You will see "Payment Successful" or a notification when it is confirmed.`,
    ['pay', 'payment', 'card', 'bank transfer', 'transfer', 'ussd', 'apple pay', 'google pay', 'checkout', 'how to pay', 'payment methods'],
  ),
  doc(
    'payment-problems',
    'Payment problems: pending, failed or charged twice',
    `• "Payment is being confirmed": some banks take longer. Wait a few minutes; you will be notified. On a bank transfer screen you can tap "Check again".
• Payment failed or cancelled: you were not charged for it. Tap "Start a new payment" or "Pay another way".
• The transfer account expired: start a new payment and transfer to the new account.
• Money left your account but the booking or order is not confirmed: do not pay again. Ask App help to talk to a person, or use Live chat in Profile, then Help and support, with the date and amount.`,
    ['payment failed', 'failed payment', 'payment pending', 'debited', 'charged', 'charged twice', 'double charge', 'money deducted', 'refund', 'not confirmed', 'transfer expired', 'payment problem', 'payment error'],
  ),
  doc(
    'prescriptions',
    'Your prescriptions and ordering prescribed medicines',
    `When a doctor prescribes medicines after a consultation, you can see and order them. Open "My prescriptions" from the prescription banner on Home or from your appointment.
To order: choose your medicines, add your delivery address, then choose a pharmacy near you that has them. The pharmacist checks your prescription before sending your order.`,
    ['prescription', 'prescriptions', 'e-prescription', 'my prescriptions', 'order prescription', 'prescribed medicines', 'buy prescribed', 'digital prescription'],
  ),
  doc(
    'pharmacy',
    'Buying medicines from a pharmacy',
    `On Home, tap Pharmacy. Browse pharmacies near you or search for a product, add items to your cart, and tap "View cart".
At checkout, set where to deliver and a contact number the rider can call. The total shows the delivery fee and service charge before you pay. Items from different pharmacies are delivered separately.
Ask a licensed doctor before you buy, and always follow the label and your prescription.`,
    ['pharmacy', 'buy medicine', 'medicines', 'drugs', 'cart', 'shop', 'order medicine', 'delivery fee', 'service charge', 'pharmacies near me'],
  ),
  doc(
    'orders',
    'Track your orders',
    `Tap the Orders tab at the bottom to see your medicine orders. Open one to track it: being prepared, on the way with a rider, then delivered.
Delivered and cancelled orders are in your order history. If something is wrong with an order, ask App help to talk to a person.`,
    ['orders', 'order', 'track order', 'tracking', 'where is my order', 'delivery', 'rider', 'order history', 'delivered', 'cancelled order', 'late delivery'],
  ),
  doc(
    'delivery-address',
    'Delivery address and saved places',
    `When you order, tap "Deliver to" or "Change address". Search for a street, area or landmark, or tap "Use my location", then move the map to the exact spot. Give it a name like Home or Office and tap "Save place".
Location access helps find nearby pharmacies and deliver to the right address. If it is off, turn it on for Instant Doctor in your phone settings.`,
    ['address', 'delivery address', 'change address', 'location', 'my location', 'saved places', 'map', 'location permission', 'home address'],
  ),
  doc(
    'lab-results',
    'Lab results and doctor interpretation',
    `On Home, tap Lab Results. Tap "Add a report" and add clear photos or PDF documents (up to 10 files), then continue. You will see a quote; pay to send it for review.
A qualified medical professional reviews it and you receive a downloadable interpretation report. Its status shows as "In review" until it is ready. Tap "Save to device" to download it.`,
    ['lab results', 'lab', 'results', 'test results', 'upload results', 'interpretation', 'diagnostics', 'report', 'blood test', 'lab report', 'download report'],
  ),
  doc(
    'my-care-place',
    'My Care Place: care plans and readings',
    `My Care Place keeps your medication, readings and family care together. Open it from Home ("Stay on top of your care", or the My Care Place tile).
Create a care plan for blood pressure or blood sugar: enter readings exactly as your device shows them, set daily reminders and add your doctor's instructions. The plan shows when a doctor review is due, with a button to book one. You can edit or delete a reading or the whole plan.`,
    ['my care place', 'care place', 'care plan', 'blood pressure', 'blood sugar', 'glucose', 'readings', 'log reading', 'track', 'monitor', 'chronic', 'review'],
  ),
  doc(
    'medication-tracker',
    'Medication tracker and reminders',
    `Open My Care Place, then Medication. Tap "Add medication", enter the name and instructions, choose the reminder times and your treatment dates, and save.
When a reminder comes, mark it as taken or missed. You will also see when a refill is due soon and when a course is completed.
To make reminders ring like an alarm (even on silent, until you respond), tap the Profile tab, then the Settings icon at the top, then Medication reminders.`,
    ['medication', 'medications', 'medicine reminder', 'reminder', 'pill reminder', 'tracker', 'alarm', 'add medication', 'taken', 'missed', 'refill', 'ring', 'silent'],
  ),
  doc(
    'family-care',
    'Family care: add family members',
    `Care for your children, parents or partner from one phone. Open Profile, then "Family members" (or from My Care Place).
Tap "Add family member" and enter a few details. For each person you can keep allergies, conditions, blood group and current medicines, book a doctor for them ("Choose who this consultation is about") and get caregiver reminders.
Family care uses a family plan, billed monthly; you can cancel any time. The price is shown before you pay.`,
    ['family', 'family care', 'family members', 'add family', 'children', 'kids', 'child', 'parents', 'mum', 'partner', 'spouse', 'caregiver', 'family plan', 'dependants'],
  ),
  doc(
    'emergency-card-summary',
    'Emergency card and sharing a care summary',
    `Each person in Family care has an emergency card with allergies, blood group and current medicines, ready to show any doctor.
To share a care summary, open the person and tap "Create & share link". Anyone with the link can view allergies, medicines and recent readings until it expires. You can revoke the link at any time.`,
    ['emergency card', 'care summary', 'share link', 'share summary', 'revoke link', 'allergies', 'blood group', 'medical card'],
  ),
  doc(
    'hmo',
    'Use your HMO (health insurance)',
    `Open Profile, then "My HMO". Choose your HMO from the list, enter your enrollee ID (it is on your HMO card or welcome message), and confirm it's you with your surname, phone number or date of birth as your HMO has it.
Once linked, prices in the app already include your cover. For services your HMO approves first, send a request; approved requests show a PA code you can copy.
To stop using it, open My HMO and tap "Unlink this membership".`,
    ['hmo', 'insurance', 'health insurance', 'cover', 'coverage', 'enrollee', 'enrollee id', 'link hmo', 'pa code', 'approval', 'unlink', 'covered'],
  ),
  doc(
    'referrals',
    'Refer & earn',
    `Open Profile, then "Referrals". Tap "Become a referral partner", choose your referral code and share it with friends and family; they enter it when they sign up.
You earn on their sign-up and on payments they make. Add a payout account to receive your earnings. The Referrals screen shows your balance, the current rewards, when payouts are made and the minimum payout.`,
    ['referral', 'referrals', 'refer', 'invite', 'invite friends', 'earn', 'earnings', 'referral code', 'payout', 'commission', 'rewards'],
  ),
  doc(
    'health-tips',
    'Health tips',
    `On Home, tap Health Tips to read trusted articles from our doctors. Choose a topic or search for an article.`,
    ['health tips', 'tips', 'articles', 'blog', 'read', 'topics', 'learn'],
  ),
  doc(
    'profile',
    'Your profile and medical information',
    `Tap the Profile tab. There you will find:
• Personal information: name, contact details and address.
• Medical profile: measurements such as height and weight, blood group and health information that doctors see when you book.
• Family members, My HMO and Referrals.
• Support and information: Help and support, privacy policy, terms and About.
To change your photo, tap it on the profile page.`,
    ['profile', 'account', 'personal information', 'medical profile', 'edit profile', 'name', 'phone number', 'address', 'photo', 'blood group', 'height', 'weight', 'complete profile'],
  ),
  doc(
    'sign-in',
    'Signing in, passwords and codes',
    `Sign in with your email and password, or with Google or Apple. New accounts confirm the email with a 5-digit code.
Forgot your password? On the sign-in screen tap "Forgot password?", enter your email, then the code we send and your new password.
No code? Check your spam or promotions folder, or wait for the timer and resend.`,
    ['sign in', 'login', 'log in', 'sign up', 'create account', 'register', 'password', 'forgot password', 'reset password', 'code', 'otp', 'verification', 'google', 'apple', 'email'],
  ),
  doc(
    'app-lock',
    'App lock and PIN',
    `Instant Doctor can lock with a PIN or your phone's Face ID or fingerprint, to keep your health information private. You set the PIN after signing in.
Forgot your PIN? On the lock screen tap "Forgot PIN?" and sign in again to set a new one.`,
    ['pin', 'app lock', 'lock', 'forgot pin', 'face id', 'fingerprint', 'biometric', 'security', 'locked', 'account locked'],
  ),
  doc(
    'country-currency',
    'Country, region and currency',
    `You choose your country and currency when you sign up; prices show in that currency. If consultations are not available in your region yet, the app says so.
If you chose the wrong country, ask App help to talk to a person or use Live chat in Profile, then Help and support.`,
    ['country', 'currency', 'region', 'wrong country', 'change currency', 'naira', 'dollar', 'not available in my country'],
  ),
  doc(
    'settings',
    'Appearance and reminder settings',
    `Tap the Profile tab, then the Settings icon at the top. In Settings you can choose the appearance (light, dark or match your device), how medication reminders get your attention, and see your country and currency.`,
    ['settings', 'dark mode', 'theme', 'appearance', 'light mode', 'reminder sound'],
  ),
  doc(
    'help-support',
    'Help and support: live chat, email and App help',
    `Open Profile, then "Help and support":
• App help: this automated assistant, for questions about using the app. It can bring in a person from our team.
• Live chat: chat with a support agent in real time.
• Email support: send us a message and we'll reply.
App help cannot answer health questions. For those, book a consultation; in an emergency, call your local emergency number.`,
    ['help', 'support', 'contact', 'contact us', 'customer care', 'live chat', 'email support', 'agent', 'human', 'person', 'complaint', 'app help', 'assistant'],
  ),
  doc(
    'policies',
    'Privacy, terms and cancellation policy',
    `Open Profile, then "Terms and conditions" to read the Privacy policy, Terms of service, Cancellation policy (how cancellations and refunds work for appointments), Medical disclaimer and User consent. "Privacy policy" in Profile opens the privacy policy directly.
To ask about deleting your account, ask App help to talk to a person or use Live chat.`,
    ['privacy', 'privacy policy', 'terms', 'terms of service', 'cancellation policy', 'cancel', 'refund policy', 'disclaimer', 'consent', 'delete account', 'close account'],
  ),
  doc(
    'notifications',
    'Notifications',
    `Tap the bell on Home to see your notifications. Instant Doctor tells you about appointment reminders, messages from your doctor, payment confirmations, order updates and medication reminders.
If you do not get them, allow notifications for Instant Doctor in your phone settings.`,
    ['notifications', 'notification', 'alerts', 'bell', 'not getting notifications', 'reminders', 'push'],
  ),
  doc(
    'about',
    'About Instant Doctor',
    `Instant Doctor is a telehealth platform that connects patients with licensed doctors. Open Profile, then "About Instant Doctor" for the app version and what you can do. "Rate Instant Doctor" in Profile takes you to the app store.`,
    ['about', 'who are you', 'company', 'version', 'rate app', 'review app', 'telehealth', 'licensed', 'bumpcare', 'bump care'],
  ),
];

export const PRODUCT_ARTICLES: ProductArticle[] = [...MAMA_CARES, ...INSTANT_DOCTOR];
