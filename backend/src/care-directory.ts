import { Router } from 'express';
import { z } from 'zod';
import type { AccountStore } from './auth.ts';
import type { InventoryModels } from './models.ts';
import type { PipelineStage } from 'mongoose';

const querySchema = z.strictObject({
  role: z.enum(['doctor', 'pharmacy']),
  search: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
const pageSize = 24;
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface DirectoryListing { id: string; name: string; organization: string; location: string }

export async function listCareDirectory(store: AccountStore, models: InventoryModels, role: 'doctor' | 'pharmacy', search: string, page = 1, limit = 24) {
  const pattern = new RegExp(escapeRegex(search), 'i');
  const pipeline: PipelineStage[] = [
      { $match: {
        role, 'provider.status': 'approved',
        ...(role === 'doctor' && { 'doctorPractice.active': true }),
        ...(search ? { $or: [
          ...(role === 'doctor' ? [
            { name: pattern }, { 'doctorPractice.clinic': pattern },
            { 'doctorPractice.specialty': pattern }, { 'doctorPractice.area': pattern }, { 'doctorPractice.address': pattern },
          ] : [{ 'provider.organization': pattern }, { 'provider.location': pattern }]),
        ] } : {}),
      } },
      ...(role === 'pharmacy' ? [
        { $set: { pharmacyId: { $toString: '$_id' } } },
        { $lookup: {
          from: models.Pharmacy.collection.name, localField: 'pharmacyId', foreignField: '_id', as: 'pharmacy',
        } },
        { $match: { pharmacy: { $elemMatch: { active: true, verified: true } } } },
      ] as PipelineStage[] : []),
      { $sort: { [role === 'doctor' ? 'doctorPractice.clinic' : 'provider.organization']: 1, _id: 1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit + 1 },
      { $project: {
        _id: 0, id: { $toString: '$_id' },
        name: role === 'doctor' ? '$name' : '$provider.organization',
        organization: role === 'doctor' ? '$doctorPractice.clinic' : '$provider.organization',
        location: role === 'doctor' ? '$doctorPractice.address' : '$provider.location',
      } },
    ];
  return store.accounts.aggregate<DirectoryListing>(pipeline).option({ maxTimeMS: 5000 });
}

// Lightweight approved listings for the directory API and the patient assistant.
export function createCareDirectoryRouter(store: AccountStore, models: InventoryModels) {
  const router = Router();
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ message: 'Choose a valid directory and search.' });
      return;
    }
    const { role, search, page } = parsed.data;
    try {
      const records = await listCareDirectory(store, models, role, search, page, pageSize);
      res.json({ listings: records.slice(0, pageSize), page, hasMore: records.length > pageSize && page < 1000 });
    } catch {
      res.status(503).json({ message: 'The care directory is temporarily unavailable.' });
    }
  });
  return router;
}
