import { randomUUID } from 'node:crypto';
import { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Schema, Types, type Connection, type PipelineStage } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import {
  DoctorDiscoveryError, confirmMapPoint, findPlaces, getMapTile, getPracticeMap, matchesPracticeArea,
  type ConfirmMapPoint, type FindPlaces, type GetMapTile, type GetPracticeMap, type PlaceMatch,
} from './doctor-geocoding.ts';

import type { DoctorPractice } from './doctor-practice-model.ts';

const matchSchema = new Schema<PlaceMatch>({
  label: String, latitude: Number, longitude: Number, kind: String,
}, { _id: false });
interface Lookup {
  _id: string;
  doctorId: string;
  address: string;
  area: string;
  matches: PlaceMatch[];
  expiresAt: Date;
}
const lookupSchema = new Schema<Lookup>({
  _id: String, doctorId: String, address: String, area: String, matches: [matchSchema],
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

const cleanText = (min: number, max: number) => z.string().max(max)
  .refine(text => !/[\p{Cc}\p{Cf}]/u.test(text))
  .transform(text => text.normalize('NFKC').trim().replace(/\s+/gu, ' '))
  .pipe(z.string().min(min).max(max));
const addressFields = { address: cleanText(6, 180), area: cleanText(2, 90) };
const addressInput = z.strictObject(addressFields);
const lookupIdSchema = z.uuid();
const pinInput = addressInput.extend({
  latitude: z.number().min(-85.051129).max(85.051129),
  longitude: z.number().min(-180).max(180),
});
const saveInput = z.strictObject({
  ...addressFields,
  clinic: cleanText(2, 100),
  specialty: cleanText(2, 80),
  feePoisha: z.number().int().min(0).max(10_000_000),
  active: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
  selection: z.strictObject({ lookupId: lookupIdSchema, index: z.number().int().min(0).max(4) }).optional(),
});
const numericParam = (min: number, max: number) => z.string().trim().min(1)
  .regex(/^-?\d+(?:\.\d+)?$/).transform(Number).pipe(z.number().min(min).max(max));
const searchInput = z.strictObject({
  search: cleanText(0, 100).default(''), specialty: cleanText(0, 80).default(''), area: cleanText(0, 90).default(''),
  latitude: numericParam(-90, 90).optional(), longitude: numericParam(-180, 180).optional(),
  radiusKm: numericParam(1, 100).optional(),
  page: numericParam(1, 1000).pipe(z.number().int()).optional().transform(page => page ?? 1),
}).refine(q => {
  const parts = [q.latitude, q.longitude, q.radiusKm];
  return parts.every(value => value === undefined) || parts.every(value => value !== undefined);
});
const centerInput = z.strictObject({ query: cleanText(2, 100) });
const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
const pageSize = 12;
const approved = { role: 'doctor', 'provider.status': 'approved' } as const;
const published = { ...approved, 'doctorPractice.active': true };
const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

function parse<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DoctorDiscoveryError(400, message);
  return result.data;
}

export function practicePoint(practice: DoctorPractice): PlaceMatch {
  const [longitude, latitude] = practice.location.coordinates;
  return { latitude, longitude, label: practice.confirmedAddress, kind: practice.matchKind };
}

export function buildDoctorSearch(query: z.output<typeof searchInput>): PipelineStage[] {
  const { search, specialty, area, latitude, longitude, radiusKm, page } = query;
  const literal = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  const contains = (field: string, word: string) => ({ [field]: literal(word) });
  const filters = {
    ...published,
    ...(search && { $or: ['name', 'doctorPractice.clinic', 'doctorPractice.specialty', 'doctorPractice.area']
      .map(field => contains(field, search)) }),
    ...(specialty && { 'doctorPractice.specialty': new RegExp(`^${literal(specialty).source}$`, 'iu') }),
    ...(area && contains('doctorPractice.area', area)),
  };
  const nearby = latitude !== undefined && longitude !== undefined && radiusKm !== undefined;
  return [
    ...(nearby ? [{
      $geoNear: {
        near: { type: 'Point', coordinates: [longitude, latitude] }, key: 'doctorPractice.location',
        distanceField: 'distanceMeters', maxDistance: radiusKm * 1000, spherical: true, query: filters,
      },
    } satisfies PipelineStage.GeoNear] : [{ $match: filters } satisfies PipelineStage.Match]),
    { $sort: nearby ? { distanceMeters: 1, _id: 1 } : { name: 1, _id: 1 } },
    { $skip: (page - 1) * pageSize },
    { $limit: pageSize + 1 },
    { $project: {
      _id: 0, id: { $toString: '$_id' }, name: 1, clinic: '$doctorPractice.clinic',
      specialty: '$doctorPractice.specialty', area: '$doctorPractice.area',
      address: '$doctorPractice.address', feePoisha: '$doctorPractice.feePoisha',
      ...(nearby && { distanceMeters: 1 }),
    } },
  ];
}

const handleDoctorError: ErrorRequestHandler = (error, req, res, next) => {
  if (error instanceof DoctorDiscoveryError) {
    res.status(error.status).json({ message: error.message });
    return;
  }
  handleServiceError(error, req, res, next);
};

export async function createDoctorDiscovery(db: Connection, store: AccountStore, lookup: FindPlaces = findPlaces, map: GetPracticeMap = getPracticeMap,
  confirmPin: ConfirmMapPoint = confirmMapPoint, tile: GetMapTile = getMapTile) {
  const Lookups = db.model('DoctorLocationLookup', lookupSchema, 'doctor_location_lookups');
  await Lookups.createIndexes();
  const practice = writeProtectedRouter();
  const directory = Router();
  const mapLimit = rateLimit({ windowMs: 60_000, limit: 45, message: { message: 'Try loading the map again in a moment.' } });

  practice.use(async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (!account || account.role !== 'doctor' || account.provider?.status !== 'approved') {
      throw new DoctorDiscoveryError(account ? 403 : 401, 'Sign in with an approved doctor account to manage a practice.');
    }
    res.locals.doctor = account;
    next();
  });

  practice.get('/', (_req, res) => {
    const { doctorPractice: listing } = res.locals.doctor;
    res.json({ practice: listing ?? null });
  });

  const lookupLimit = rateLimit({
    windowMs: 60_000, limit: 15, keyGenerator: (_req, res) => res.locals.doctor._id.toString(),
    message: { message: 'Too many location requests. Try again in a minute.' },
  });

  async function saveLookup(doctorId: string, address: string, area: string, matches: PlaceMatch[]) {
    const lookupId = randomUUID();
    await Lookups.create({ _id: lookupId, doctorId, address, area, matches,
      expiresAt: new Date(Date.now() + 15 * 60_000) });
    return { lookupId, matches };
  }

  practice.post('/locations', lookupLimit, async (req, res) => {
    const { address, area } = parse(addressInput, req.body, 'Enter the clinic’s street address and practice area.');
    const matches = await lookup(`${address}, ${area}, Bangladesh`, 'practice', area);
    if (!matches.length) throw new DoctorDiscoveryError(422, 'No street or building matched this practice area. Try a more specific address or choose on map.');
    res.json(await saveLookup(res.locals.doctor._id.toString(), address, area, matches));
  });

  practice.post('/map-center', lookupLimit, async (req, res) => {
    const { area } = parse(z.strictObject({ area: addressFields.area }), req.body, 'Enter the practice area first.');
    const matches = await lookup(`${area}, Bangladesh`, 'area', area);
    if (!matches.length) throw new DoctorDiscoveryError(422, 'The map could not find this area. Try the neighborhood and city, separated by a comma.');
    res.json({ center: matches[0] });
  });

  practice.post('/locations/pin', lookupLimit, async (req, res) => {
    const { address, area, latitude, longitude } = parse(pinInput, req.body, 'Enter a practice address and select a valid map pin.');
    const point = await confirmPin({ latitude, longitude }, area);
    res.json(await saveLookup(res.locals.doctor._id.toString(), address, area, [point]));
  });

  practice.get('/tiles/:zoom/:x/:y', rateLimit({
    windowMs: 60_000, limit: 240, keyGenerator: (_req, res) => res.locals.doctor._id.toString(),
    message: { message: 'Too many map tiles requested. Try again in a minute.' },
  }), async (req, res) => {
    const zoom = parse(numericParam(0, 19).pipe(z.number().int()), req.params.zoom, 'Invalid map zoom.');
    const index = numericParam(0, 2 ** zoom - 1).pipe(z.number().int());
    const x = parse(index, req.params.x, 'Invalid map tile.');
    const y = parse(index, req.params.y, 'Invalid map tile.');
    const image = await tile(zoom, x, y);
    res.set('Cache-Control', 'private, max-age=1800').type(image.type).send(image.bytes);
  });

  practice.get('/locations/:lookupId/:index/map', mapLimit, async (req, res) => {
    const lookupId = parse(lookupIdSchema, req.params.lookupId, 'Invalid address lookup.');
    const index = parse(z.coerce.number().int().min(0).max(4), req.params.index, 'Invalid map result.');
    const saved = await Lookups.findOne({
      _id: lookupId, doctorId: res.locals.doctor._id.toString(), expiresAt: { $gt: new Date() },
    }).lean();
    const point = saved?.matches[index];
    if (!point) throw new DoctorDiscoveryError(404, 'This address result has expired. Search again.');
    const image = await map(point);
    res.type(image.type).send(image.bytes);
  });

  practice.patch('/', async (req, res) => {
    const input = parse(saveInput, req.body, 'Check the practice details, consultation fee and location.');
    const doctor = res.locals.doctor;
    const old: DoctorPractice | undefined = doctor.doctorPractice;
    if ((old?.revision ?? 0) !== input.expectedRevision) throw new DoctorDiscoveryError(409, 'This listing changed. Reload it before saving.');

    let point: PlaceMatch;
    if (input.selection) {
      const saved = await Lookups.findOne({
        _id: input.selection.lookupId, doctorId: doctor._id.toString(), address: input.address,
        area: input.area, expiresAt: { $gt: new Date() },
      }).lean();
      const match = saved?.matches[input.selection.index];
      if (!match || !matchesPracticeArea(match.label, input.area)) {
        throw new DoctorDiscoveryError(422, 'Look up the current address or confirm a new map pin before saving.');
      }
      point = match;
    } else if (old && old.address === input.address && old.area === input.area) {
      point = practicePoint(old);
    } else {
      throw new DoctorDiscoveryError(422, 'Search for the current address and select its location before saving.');
    }

    const listing: DoctorPractice = {
      clinic: input.clinic, specialty: input.specialty, area: input.area, address: input.address,
      feePoisha: input.feePoisha, active: input.active, revision: input.expectedRevision + 1,
      location: { type: 'Point', coordinates: [point.longitude, point.latitude] },
      confirmedAddress: point.label, matchKind: point.kind, updatedAt: new Date(),
    };
    const result = await store.accounts.updateOne({
      _id: doctor._id, ...approved,
      ...(old ? { 'doctorPractice.revision': input.expectedRevision } : { doctorPractice: { $exists: false } }),
    }, { $set: { doctorPractice: listing } }, { runValidators: true });
    if (!result.matchedCount) throw new DoctorDiscoveryError(409, 'The listing or account status changed. Reload before saving.');
    res.json({ practice: listing });
  });

  directory.use(noStore);
  directory.get('/', async (req, res) => {
    const query = parse(searchInput, req.query, 'Check the doctor search filters and distance.');
    const records = await store.accounts.aggregate(buildDoctorSearch(query)).option({ maxTimeMS: 5000 });
    res.json({ doctors: records.slice(0, pageSize), page: query.page, hasMore: query.page < 1000 && records.length > pageSize });
  });

  directory.get('/specialties', async (_req, res) => {
    const values = await store.accounts.aggregate<{ label: string }>([
      { $match: published },
      { $sort: { 'doctorPractice.specialty': 1, _id: 1 } },
      { $group: { _id: { $toLower: '$doctorPractice.specialty' }, label: { $first: '$doctorPractice.specialty' } } },
      { $sort: { label: 1 } }, { $limit: 200 }, { $project: { _id: 0, label: 1 } },
    ]).option({ maxTimeMS: 5000 });
    res.json({ specialties: values.map(item => item.label) });
  });

  directory.get('/areas', rateLimit({
    windowMs: 60_000, limit: 12, message: { message: 'Too many area searches. Try again in a minute.' },
  }), async (req, res) => {
    const { query } = parse(centerInput, req.query, 'Enter a valid search area.');
    const matches = await lookup(query, 'area');
    res.json({ matches });
  });

  directory.get('/:id/map', mapLimit, async (req, res) => {
    const id = parse(objectId, req.params.id, 'Invalid practice identifier.');
    const item = await store.accounts.findOne({ _id: new Types.ObjectId(id), ...published }).select('doctorPractice').lean();
    if (!item?.doctorPractice) throw new DoctorDiscoveryError(404, 'This practice is no longer listed.');
    const image = await map(practicePoint(item.doctorPractice));
    res.type(image.type).send(image.bytes);
  });

  practice.use(handleDoctorError);
  directory.use(handleDoctorError);
  return { practice, directory };
}
