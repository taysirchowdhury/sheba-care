import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router, json, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Schema, type Connection } from 'mongoose';
import { z } from 'zod';
import { createSocketGrants } from './socket-grants.ts';
import { doctorPracticeSchema, type DoctorPractice } from './doctor-practice-model.ts';

const deriveKey = promisify(scrypt) as (
  password: string, salt: Buffer, size: number, options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>;
const sessionCookie = 'sheba_session';
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const cookieOptions = {
  httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/',
};
const email = z.string().trim().max(254).toLowerCase().pipe(z.email());
const signup = z.strictObject({
  name: z.string().trim().min(2).max(80),
  email,
  password: z.string().min(12).max(128),
});
const login = z.strictObject({ email, password: z.string().min(1).max(128) });
const portalRole = z.enum(['patient', 'doctor', 'pharmacy', 'admin']);

export type Role = 'patient' | 'doctor' | 'pharmacy' | 'admin';
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
interface Review { status: ReviewStatus; reason: string; reviewerId: string; at: Date }
interface Provider {
  organization: string; location: string; registration: string; status: ReviewStatus; reviews: Review[];
}
interface Account { name: string; email: string; passwordHash: string; role: Role; provider?: Provider; doctorPractice?: DoctorPractice; consultationBookingEpoch?: number; clinicQueueEpoch?: number }
const reviewSchema = new Schema<Review>({
  status: String, reason: String, reviewerId: String, at: Date,
}, { _id: false });
const providerSchema = new Schema<Provider>({
  organization: String, location: String, registration: String, status: String, reviews: [reviewSchema],
}, { _id: false });
const application = signup.extend({
  organization: z.string().trim().min(2).max(100),
  location: z.string().trim().min(2).max(160),
  registration: z.string().trim().toUpperCase().min(3).max(60),
});
interface Session { _id: string; accountId: string; expiresAt: Date }
const accountSchema = new Schema<Account>({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['patient', 'doctor', 'pharmacy', 'admin'], required: true },
  provider: providerSchema,
  doctorPractice: doctorPracticeSchema,
  consultationBookingEpoch: { type: Number, default: 0 },
  clinicQueueEpoch: { type: Number, default: 0 },
}, { timestamps: true });
accountSchema.index({ role: 1, 'provider.registration': 1 }, {
  unique: true, partialFilterExpression: { 'provider.registration': { $type: 'string' } },
});
accountSchema.index({ 'doctorPractice.location': '2dsphere' });
const sessionSchema = new Schema<Session>({
  _id: { type: String, required: true },
  accountId: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const publicAccount = ({ name, email, role, provider }: Account) => ({
  name, email, role,
  ...(provider ? {
    provider: {
      organization: provider.organization, location: provider.location, status: provider.status,
      reviewNote: provider.reviews.at(-1)?.reason,
    },
  } : {}),
});

async function hashPassword(password: string, salt: Buffer) {
  // The lower memory setting keeps parallel verification practical on small hosts.
  return deriveKey(password, salt, 64, { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

/** The session digest from a Cookie header; shared by HTTP requests and Socket.IO handshakes. */
function cookieSessionKey(cookie: string | undefined) {
  const value = cookie?.match(/(?:^|;\s*)sheba_session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
  return value ? digest(value) : undefined;
}
const sessionKey = (req: Request) => cookieSessionKey(req.get('cookie'));

export async function createAccountStore(db: Connection) {
  const accounts = db.model('Account', accountSchema, 'auth_accounts');
  const sessions = db.model('AccountSession', sessionSchema, 'auth_sessions');
  await Promise.all([accounts.createIndexes(), sessions.createIndexes()]);

  const grants = createSocketGrants();

  async function findAccountBySessionKey(key: string | null | undefined) {
    const session = key && await sessions.findOne({ _id: key, expiresAt: { $gt: new Date() } }).lean();
    return session ? accounts.findById(session.accountId).lean() : null;
  }
  const findAccountByCookie = (cookie: string | undefined) => findAccountBySessionKey(cookieSessionKey(cookie));
  const findSignedInAccount = (req: Request) => findAccountByCookie(req.get('cookie'));

  async function issueSocketGrant(req: Request) {
    const key = sessionKey(req);
    if (!key || !await findAccountBySessionKey(key)) return null;
    return grants.issue(key);
  }
  // The session (including logout/revocation) is checked again when the grant is consumed.
  const findAccountBySocketGrant = (grant: unknown) => findAccountBySessionKey(grants.consume(grant));

  async function addAccount(details: z.infer<typeof signup>, role: Role, provider?: Provider) {
    const { name, email, password } = signup.parse(details);
    const salt = randomBytes(16);
    const key = await hashPassword(password, salt);
    return accounts.create({
      name, email, passwordHash: `${salt.toString('hex')}:${key.toString('hex')}`, role, provider,
    });
  }

  return { accounts, sessions, findSignedInAccount, findAccountByCookie, issueSocketGrant, findAccountBySocketGrant, addAccount };
}

export type AccountStore = Awaited<ReturnType<typeof createAccountStore>>;

/** The browser origin allowed to send writes and to join private live-update rooms. */
export const appOrigin = () => process.env.APP_ORIGIN ?? 'http://127.0.0.1:5173';

export function writeProtectedRouter({ jsonLimit = '8kb' }: { jsonLimit?: string } = {}) {
  const router = Router();
  const writeOrigin = appOrigin();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' &&
        (req.get('X-Sheba-Request') !== '1' || (origin && origin !== writeOrigin))) {
      res.status(403).json({ message: 'Reload the page and try again.' });
      return;
    }
    next();
  });
  router.use(json({ limit: jsonLimit }));
  return router;
}

export function handleServiceError(error: unknown, _req: Request, res: Response, _next: unknown) {
  const status = (error as { status?: number }).status;
  if (status === 400 || status === 413) {
    res.status(status).json({ message: 'Check the information you entered and try again.' });
    return;
  }
  const name = error instanceof Error && /^[A-Za-z]+Error$/.test(error.name) ? error.name : 'UnknownError';
  const code = (error as { code?: unknown })?.code;
  console.error(`Sheba-Care request failed. type=${name}${typeof code === 'number' ? ` code=${code}` : ''}`);
  res.status(503).json({ message: 'This service is temporarily unavailable. Try again shortly.' });
}

export function createAuthRouter({ accounts, sessions, findSignedInAccount, issueSocketGrant, addAccount }: AccountStore) {
  const auth = writeProtectedRouter();
  const attemptLimit = rateLimit({
    windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { message: 'Too many account attempts. Wait a few minutes before trying again.' },
  });

  async function beginSession(req: Request, res: Response, account: Account & { id: string }) {
    const token = randomBytes(32).toString('base64url');
    const previous = sessionKey(req);
    if (previous) await sessions.deleteOne({ _id: previous });
    await sessions.create({
      _id: digest(token), accountId: account.id, expiresAt: new Date(Date.now() + sessionLifetime),
    });
    res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionLifetime });
  }

  async function register(req: Request, res: Response, portal: 'patient' | 'doctor' | 'pharmacy') {
    const providerResult = portal === 'patient' ? undefined : application.safeParse(req.body);
    const result = providerResult ?? signup.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ message: 'Check each field and use a password of at least 12 characters.' });
      return;
    }
    const { name, email, password } = result.data;
    const provider: Provider | undefined = providerResult?.success ? {
      organization: providerResult.data.organization, location: providerResult.data.location,
      registration: providerResult.data.registration, status: 'pending', reviews: [],
    } : undefined;
    try {
      const account = await addAccount({ name, email, password }, portal, provider);
      await beginSession(req, res, account);
      res.status(201).json({ account: publicAccount(account) });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      res.status(409).json({ message: 'An account already uses this email or registration number. Check your details or sign in.' });
    }
  }

  auth.post('/signup', attemptLimit, (req, res) => register(req, res, 'patient'));
  auth.post('/signup/doctor', attemptLimit, (req, res) => register(req, res, 'doctor'));
  auth.post('/signup/pharmacy', attemptLimit, (req, res) => register(req, res, 'pharmacy'));

  async function signIn(req: Request, res: Response, role?: Role) {
    const result = login.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ message: 'Enter your email and password.' });
      return;
    }
    const account = await accounts.findOne({ email: result.data.email }).select('+passwordHash');
    const [salt, storedKey] = account?.passwordHash.split(':') ?? [];
    const key = await hashPassword(result.data.password, salt ? Buffer.from(salt, 'hex') : Buffer.alloc(16));
    const expected = storedKey ? Buffer.from(storedKey, 'hex') : Buffer.alloc(64);
    if (!account || expected.length !== key.length || !timingSafeEqual(key, expected) || (role && account.role !== role)) {
      res.status(401).json({ message: role ? 'The email or password is incorrect for this portal.' : 'The email or password is incorrect.' });
      return;
    }
    await beginSession(req, res, account);
    res.json({ account: publicAccount(account) });
  }

  // Existing API clients use the generic login; each website portal uses its scoped route.
  auth.post('/login', attemptLimit, (req, res) => signIn(req, res));
  auth.post('/login/:portal', attemptLimit, (req, res) => {
    const parsed = portalRole.safeParse(req.params.portal);
    if (!parsed.success) {
      res.status(400).json({ message: 'Choose a valid sign-in portal.' });
      return;
    }
    return signIn(req, res, parsed.data);
  });

  auth.get('/session', async (req, res) => {
    const account = await findSignedInAccount(req);
    if (!account) {
      res.status(401).json({ message: 'Please sign in to continue.' });
      return;
    }
    res.json({ account: publicAccount(account) });
  });

  auth.post('/socket-grant', rateLimit({
    windowMs: 60_000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { message: 'Too many live connection attempts. Try again shortly.' },
  }), async (req, res) => {
    res.json({ grant: await issueSocketGrant(req) });
  });

  auth.post('/logout', async (req, res) => {
    const key = sessionKey(req);
    if (key) await sessions.deleteOne({ _id: key });
    res.clearCookie(sessionCookie, cookieOptions).status(204).end();
  });

  auth.use(handleServiceError);

  return auth;
}
