import { Types, type Connection } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import type { InventoryModels } from './models.ts';

const decision = z.strictObject({
  status: z.enum(['approved', 'rejected', 'suspended']),
  reason: z.string().trim().min(3).max(240),
});
const transitions = {
  pending: ['approved', 'rejected'],
  approved: ['suspended'],
  rejected: ['approved'],
  suspended: ['approved'],
};

export function createProviderReviewRouter(db: Connection, store: AccountStore, models: InventoryModels) {
  const router = writeProtectedRouter();
  router.use(async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (account?.role !== 'admin') {
      res.status(account ? 403 : 401).json({ message: 'Sign in with an administrator account.' });
      return;
    }
    res.locals.reviewerId = account._id.toString();
    next();
  });

  router.get('/', async (_req, res) => {
    const applications = await store.accounts.find({ role: { $in: ['doctor', 'pharmacy'] }, provider: { $exists: true } })
      .select('name email role provider').sort({ createdAt: -1 }).lean();
    res.json({ applications });
  });

  router.post('/:accountId/review', async (req, res) => {
    const { accountId } = req.params;
    const result = decision.safeParse(req.body);
    if (!Types.ObjectId.isValid(accountId) || !result.success) {
      res.status(400).json({ message: 'Choose a valid decision and enter a reason.' });
      return;
    }
    const { status, reason } = result.data;
    const outcome = await db.transaction(async session => {
      const account = await store.accounts.findOne({ _id: accountId, role: { $in: ['doctor', 'pharmacy'] } }).session(session);
      if (!account?.provider) return 'missing';
      if (!transitions[account.provider.status].includes(status)) return 'conflict';
      account.provider.status = status;
      account.provider.reviews.push({ status, reason, reviewerId: res.locals.reviewerId, at: new Date() });
      await account.save({ session });

      if (account.role === 'pharmacy') {
        const approved = status === 'approved';
        await models.Pharmacy.updateOne({ _id: accountId }, {
          $set: { name: account.provider.organization, verified: approved, active: approved },
        }, { session, upsert: approved });
        await models.Membership.updateOne({ actorId: accountId, pharmacyId: accountId }, {
          $set: { active: approved },
        }, { session, upsert: approved });
      }
      return 'saved';
    });
    if (outcome !== 'saved') {
      res.status(outcome === 'missing' ? 404 : 409).json({ message: 'This application changed. Reload the review queue.' });
      return;
    }
    res.status(204).end();
  });
  router.use(handleServiceError);
  return router;
}
