import {
  adminPharmacyApplicationsRouter,
  pharmacyApplicationsRouter,
} from './modules/pharmacy-applications/pharmacy-applications.routes.js';
import { doctorEarningsRouter } from './modules/doctor-payouts/doctor-payouts.routes.js';
import { Router } from 'express';
import {
  adminDownloadClicksRouter,
  downloadClicksRouter,
} from './modules/download-clicks/download-clicks.routes.js';
import { anonymousRouter } from './modules/anonymous/anonymous.routes.js';
import { appointmentsRouter } from './modules/appointments/appointments.routes.js';
import { prescriptionsRouter } from './modules/prescriptions/prescriptions.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { doctorsRouter } from './modules/doctors/doctors.routes.js';
import {
  adminDoctorApplicationsRouter,
  doctorApplicationsRouter,
} from './modules/doctor-applications/doctor-applications.routes.js';
import {
  adminHmoApplicationsRouter,
  adminHmoLinkRequestsRouter,
  adminHmoRouter,
  hmoApplicationsRouter,
  hmoMemberRouter,
} from './modules/hmo/hmo.routes.js';
import { mailCenterRouter } from './modules/mail-center/mail-center.routes.js';
import { adminBlogRouter, blogRouter } from './modules/blog/blog.routes.js';
import { healthTipsRouter } from './modules/health-tips/health-tips.routes.js';
import { labResultsRouter } from './modules/lab-results/lab-results.routes.js';
import { medicationsRouter } from './modules/medications/medications.routes.js';
import { carePlansRouter } from './modules/care-plans/care-plans.routes.js';
import {
  careSummaryRouter,
  publicCareSummaryRouter,
} from './modules/family/care-summary.routes.js';
import { familyRouter } from './modules/family/family.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { paymentsRouter } from './modules/payments/payments.routes.js';
import { pharmacyRouter } from './modules/pharmacy/pharmacy.routes.js';
import { referralsRouter } from './modules/referrals/referrals.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import { settingsRouter } from './modules/settings/settings.routes.js';
import { filesRouter, uploadsRouter } from './modules/files/files.routes.js';
import { usersRouter } from './modules/users/users.routes.js';
import { waitlistRouter } from './modules/waitlist/waitlist.routes.js';
import { walletRouter } from './modules/wallet/wallet.routes.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { pharmacyPortalRouter } from './modules/pharmacy-portal/pharmacy-portal.routes.js';
import { hmoPortalRouter } from './modules/hmo-portal/hmo-portal.routes.js';
import { subscriptionsRouter } from './modules/subscriptions/subscriptions.routes.js';
import { adminMaternalRouter, maternalRouter } from './modules/maternal/maternal.routes.js';
import { adminAssistantRouter, assistantRouter } from './modules/assistant/assistant.routes.js';
import { adminCommunityRouter, communityRouter } from './modules/community/community.routes.js';

export const apiRouter = Router();

apiRouter.use('/admin/blog', adminBlogRouter);
apiRouter.use('/admin/mail', mailCenterRouter);
apiRouter.use('/admin/hmos', adminHmoRouter);
apiRouter.use('/admin/hmo-link-requests', adminHmoLinkRequestsRouter);
apiRouter.use('/admin/hmo-applications', adminHmoApplicationsRouter);
apiRouter.use('/admin/pharmacy-applications', adminPharmacyApplicationsRouter);
apiRouter.use('/admin/doctor-applications', adminDoctorApplicationsRouter);
apiRouter.use('/admin/download-clicks', adminDownloadClicksRouter);
apiRouter.use('/admin/maternal', adminMaternalRouter);
apiRouter.use('/admin/assistant', adminAssistantRouter);
apiRouter.use('/admin/community', adminCommunityRouter);
apiRouter.use('/admin', adminRouter);
apiRouter.use('/pharmacy-portal', pharmacyPortalRouter);
apiRouter.use('/hmo-portal', hmoPortalRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/doctors', doctorsRouter);
apiRouter.use('/doctor-earnings', doctorEarningsRouter);
apiRouter.use('/doctor-applications', doctorApplicationsRouter);
apiRouter.use('/appointments', appointmentsRouter);
apiRouter.use('/prescriptions', prescriptionsRouter);
apiRouter.use('/payments', paymentsRouter);
apiRouter.use('/subscriptions', subscriptionsRouter);
apiRouter.use('/hmo-applications', hmoApplicationsRouter);
apiRouter.use('/pharmacy-applications', pharmacyApplicationsRouter);
apiRouter.use('/hmo', hmoMemberRouter);
apiRouter.use('/wallet', walletRouter);
apiRouter.use('/referrals', referralsRouter);
apiRouter.use('/lab-results', labResultsRouter);
apiRouter.use('/medications', medicationsRouter);
apiRouter.use('/care-plans', carePlansRouter);
apiRouter.use('/family-profiles', familyRouter);
apiRouter.use('/care-summary', careSummaryRouter);
apiRouter.use('/care-summaries', publicCareSummaryRouter);
apiRouter.use('/health-tips', healthTipsRouter);
apiRouter.use('/blog', blogRouter);
apiRouter.use('/notifications', notificationsRouter);
apiRouter.use('/anonymous-questions', anonymousRouter);
apiRouter.use('/reports', reportsRouter);
apiRouter.use('/waitlist', waitlistRouter);
apiRouter.use('/download-clicks', downloadClicksRouter);
apiRouter.use('/maternal', maternalRouter);
apiRouter.use('/assistant', assistantRouter);
apiRouter.use('/community', communityRouter);
apiRouter.use('/uploads', uploadsRouter);
apiRouter.use('/files', filesRouter);
apiRouter.use('/', settingsRouter); // /settings, /currencies, /video-call
apiRouter.use('/', pharmacyRouter); // /pharmacies, /products, /orders
