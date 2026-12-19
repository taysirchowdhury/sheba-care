import { batchDate } from './batch-rules.ts';
import { createServer } from 'node:http';
import express from 'express';
import { Server } from 'socket.io';
import { deploymentConfig } from './deployment-config.ts';
import { connectDatabase } from './database.ts';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { createOperatorInventoryRouter } from './operator-inventory.ts';
import { createProviderReviewRouter } from './providers.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';
import { listPublicOffers } from './inventory.ts';
import { createClinicQueue } from './clinic-queue.ts';
import { createAppointments } from './appointments.ts';
import { createConsultationSchedules } from './doctor-schedule.ts';
import { createDoctorDiscovery } from './doctor-practice.ts';
import { createCareDirectoryRouter } from './care-directory.ts';
import { createAssistantRouter } from './assistant.ts';
import { createCartRouter, createPharmacyDiscoveryRouter, createPharmacyPickupRouter, createPickupOrderRouter, createPickupStore } from './pickup.ts';
import { createCatalogAdminRouter, createCatalogRouter, createCatalogStore } from './catalog.ts';
import { createComparisonStore, createComparisonRouter } from './comparison.ts';
import { createShurjopaySandbox, sandboxCredentials } from './shurjopay-sandbox.ts';

async function start() {
  const config = deploymentConfig();
  const port = Number(process.env.PORT ?? 5000);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid PORT.');
  const db = await connectDatabase();
  const models = inventoryModels(db);
  const app = express();
  app.disable('x-powered-by');
  // Render terminates TLS at its trusted ingress. Never trust arbitrary forwarded hop counts.
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const accounts = await createAccountStore(db);
  await ensureInventoryCollections(models);
  app.use('/api/v1/auth', createAuthRouter(accounts));
  app.use('/api/v1/care-directory', createCareDirectoryRouter(accounts, models));
  const doctorDiscovery = await createDoctorDiscovery(db, accounts);
  app.use('/api/v1/doctor-directory', doctorDiscovery.directory);
  app.use('/api/v1/doctor-practice', doctorDiscovery.practice);
  const consultation = await createConsultationSchedules(db, accounts);
  app.use('/api/v1/doctor-schedule', consultation.doctor);
  app.use('/api/v1/doctor-availability', consultation.availability);
  const appointments = await createAppointments(db, accounts, consultation);
  app.use('/api/v1/appointments', appointments.patient);
  app.use('/api/v1/doctor-appointments', appointments.doctor);
  const queue = await createClinicQueue(db, accounts, appointments);
  app.use('/api/v1/clinic-sessions', queue.doctor);
  app.use('/api/v1/clinic-queue', queue.patient);
  app.use('/api/v1/provider-applications', createProviderReviewRouter(db, accounts, models));
  app.use('/api/v1/pharmacy-inventory', createOperatorInventoryRouter(db, accounts, models));
  app.use('/api/v1/assistant', await createAssistantRouter(db, accounts, models));
  const catalog = await createCatalogStore(db, models);
  app.use('/api/v1/catalog', createCatalogRouter(accounts, models, catalog));
  app.use('/api/v1/catalog-admin', createCatalogAdminRouter(db, accounts, models, catalog));
  const pickup = await createPickupStore(db, models, accounts);
  app.use('/api/v1/pharmacies', createPharmacyDiscoveryRouter(pickup));
  app.use('/api/v1/cart', createCartRouter(pickup));
  // F09: test payments are switched on only when SHURJOPAY_SANDBOX_* are set; they always use the sandbox.
  const sandbox = sandboxCredentials();
  app.use('/api/v1/pickup-orders', createPickupOrderRouter(pickup, sandbox && createShurjopaySandbox(sandbox)));
  app.use('/api/v1/pharmacy-pickup', createPharmacyPickupRouter(pickup));
  app.use('/api/v1', createComparisonRouter(accounts, models, pickup, await createComparisonStore(db)));

  app.get('/api/v1/health', async (_req, res) => {
    try {
      await db.db!.command({ ping: 1 });
      res.json({ database: 'connected' });
    } catch {
      res.status(503).json({ database: 'unavailable' });
    }
  });

  app.get('/api/v1/medicine-offers', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ offers: await listPublicOffers(models) });
    } catch {
      res.status(503).json({ message: 'Medicine offers are temporarily unavailable.' });
    }
  });

  const http = createServer(app);
  const sockets = new Server(http, {
    serveClient: false,
    cors: { origin: config.origin },
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      // Originless clients may observe public invalidation events only.
      callback(null, !origin || origin === config.origin);
    },
  });
  // Watching committed database changes works even when a writer uses another backend process.
  let liveUpdatesAvailable = true;
  sockets.use(async (socket, next) => {
    if (socket.handshake.headers.origin === config.origin || (!config.production && !socket.handshake.headers.origin)) {
      try {
        const grant = socket.handshake.auth?.grant;
        // Production never trusts cross-site cookies; local Vite proxy retains its existing cookie flow.
        const account = config.production || grant !== undefined
          ? await accounts.findAccountBySocketGrant(grant)
          : await accounts.findAccountByCookie(socket.handshake.headers.cookie);
        if (account) {
          socket.data.rooms = await pickup.orderRoomsForAccount(account);
          if (account.role === 'patient' || (account.role === 'doctor' && account.provider?.status === 'approved'))
            socket.data.rooms.push('queue:' + account.role + ':' + account._id.toString());
        }
      } catch { /* A failed private lookup must not disclose another account's rooms. */ }
    }
    next();
  });
  sockets.on('connection', socket => {
    if (Array.isArray(socket.data.rooms) && socket.data.rooms.length) void socket.join(socket.data.rooms);
    socket.emit('medicine-offers:live', liveUpdatesAvailable);
  });
  const offerCollections = [
    models.Offer.collection.name, models.Batch.collection.name, models.Product.collection.name, models.Pharmacy.collection.name, pickup.Settings.collection.name,
  ];
  const consultationCollections = [
    consultation.Schedules.collection.name, consultation.Commitments.collection.name, accounts.accounts.collection.name,
  ];
  const stream = db.db!.watch([{ $match: { 'ns.coll': { $in: [...offerCollections, ...consultationCollections] },
    operationType: { $in: ['insert', 'update', 'replace', 'delete'] } } }]);
  stream.on('change', event => {
    if (!('ns' in event && 'coll' in event.ns)) return;
    if (offerCollections.includes(event.ns.coll)) sockets.emit('medicine-offers:changed');
    // Only invalidate; availability routes apply current approval and publication checks.
    if (consultationCollections.includes(event.ns.coll)) sockets.emit('doctor-availability:changed');
  });
  stream.on('error', () => {
    console.error('Live updates unavailable. Reads remain available.');
    liveUpdatesAvailable = false;
    sockets.emit('doctor-availability:changed');
    sockets.emit('medicine-offers:live', false);
  });
  // Expiry changes eligibility without a database write. Notify open clients at the Dhaka date boundary.
  let stockDay = batchDate();
  const expiryClock = setInterval(() => { const day = batchDate(); if (day !== stockDay) { stockDay = day; sockets.emit('medicine-offers:changed'); } }, 15_000);
  expiryClock.unref();
  // F10: order status changes go only to that order's patient and pharmacy. The message carries no order details;
  // the browser re-reads the order through the normal signed-in API.
  const orderStream = pickup.Orders.watch([{ $match: { operationType: { $in: ['insert', 'update', 'replace'] } } }], { fullDocument: 'updateLookup' });
  orderStream.on('change', (change: { fullDocument?: { reference: string; status: string; accountId: string; pharmacyId: string } }) => {
    const order = change.fullDocument;
    if (!order) return;
    sockets.to([`patient:${order.accountId}`, `pharmacy:${order.pharmacyId}`]).emit('pickup-orders:changed');
  });
  orderStream.on('error', () => console.error('Live pickup order updates unavailable. Reads remain available.'));
  // Every queue mutation changes the session revision in the same transaction as the token/event.
  // Notify only the owning doctor and patients admitted to that session. No names, token IDs or status in the event.
  const queueStream = queue.Sessions.watch([{ $match: { operationType: { $in: ['insert', 'update', 'replace'] } } }], { fullDocument: 'updateLookup' });
  queueStream.on('change', async (change: { fullDocument?: { _id: string; doctorId: string } }) => {
    const session = change.fullDocument;
    if (!session) return;
    try {
      const patientIds = await queue.Tokens.distinct('patientId', { sessionId: session._id });
      sockets.to(['queue:doctor:' + session.doctorId, ...patientIds.map(id => 'queue:patient:' + id)]).emit('clinic-queue:changed');
    } catch { /* Authenticated clients also poll when visible. */ }
  });
  queueStream.on('error', () => console.error('Live clinic queue updates unavailable. Reads remain available.'));
  http.listen(port, config.host, () => console.log(`Sheba-Care API on http://${config.host}:${port}`));

  const shutdown = async () => {
    clearInterval(expiryClock);
    await stream.close();
    await orderStream.close();
    await queueStream.close();
    await sockets.close();
    await db.close();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

start().catch((error: unknown) => {
  console.error(`API startup failed (${error instanceof Error ? error.name : 'unknown error'}). Check backend/.env and run npm run db:check.`);
  process.exitCode = 1;
});
