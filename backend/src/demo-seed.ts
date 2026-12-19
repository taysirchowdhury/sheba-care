// Development-only, non-destructive bootstrap for Modules 1 and 2.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, realpath, readdir } from 'node:fs/promises';
import { isAbsolute, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { connectDatabase } from './database.ts';
import { inventoryModels, ensureInventoryCollections } from './models.ts';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { createProviderReviewRouter } from './providers.ts';
import { createCatalogStore, createCatalogRouter, createCatalogAdminRouter } from './catalog.ts';
import { createPickupStore, createCartRouter, createPharmacyDiscoveryRouter } from './pickup.ts';
import { pickupSettingsInput, closureInput, dhakaClock, dhakaInstant } from './pickup-rules.ts';
import { isActive } from './fulfillment-rules.ts';
import { changeInventory, pharmacyProductId } from './inventory.ts';
import { newMedicine, type InventoryCommand, type NewMedicine } from './stock.ts';
import { identityKey } from './catalog-rules.ts';
import { DATASET, EMAIL_PREFIX, emailFor, accounts, products, pharmacies, doctors, patients, weekFor, archiveMedicine, privateMedicine } from './demo-seed-fixtures.ts';

interface Credentials {
  dataset: string; database: string; runId: string;
  accounts: (typeof accounts[number] & { email: string; password: string })[];
}
interface Run { _id: string; runId: string; state: 'running' | 'incomplete' | 'completed'; startedAt: Date; completedAt?: Date; summary?: unknown; futureDoctorFixtures?: unknown }
const dbName = process.argv.find(arg => arg.startsWith('--database='))?.slice(11);
const outArg = process.argv.find(arg => arg.startsWith('--output-directory='))?.slice(19);
const apply = process.argv.includes('--apply');
const resume = process.argv.includes('--resume');
const args = process.argv.slice(2);
if (args.some(arg => !['--apply','--resume'].includes(arg) && !arg.startsWith('--database=') && !arg.startsWith('--output-directory='))) throw new Error('Unknown argument.');
if (!dbName || !/^sheba_care_(?:test|demo|dev)(?:_[a-z0-9_]+)?$/.test(dbName) || dbName !== process.env.MONGODB_DB || process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to run: use an explicitly named test/demo/dev database exactly matching MONGODB_DB, outside production.');
}
if (!outArg || !isAbsolute(outArg)) throw new Error('Supply an absolute --output-directory outside the project.');
const repo = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
function outside(path: string) {
  const rel = relative(repo, path);
  return rel === '..' || rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) || isAbsolute(rel);
}
if (!outside(resolve(outArg))) throw new Error('Keep credentials outside the repository.');
console.log('Demo seed plan: ' + products.length + ' shared catalog examples; ' + pharmacies.length + ' pharmacy applicants; ' + doctors.length + ' doctor applicants; ' + patients.length + ' patients; 1 test admin.');
console.log('Target: ' + dbName + '. Synthetic fixtures only; existing accounts, settings and offers are not replaced.');
if (!apply) {
  console.log('Dry run only. No database connection or changes. Add --apply to proceed.');
} else {
  await main();
}

function uuid(key: string) {
  const bytes = createHash('sha256').update(DATASET + ':' + key).digest().subarray(0,16);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const s = bytes.toString('hex');
  return s.slice(0,8)+'-'+s.slice(8,12)+'-'+s.slice(12,16)+'-'+s.slice(16,20)+'-'+s.slice(20);
}

async function main() {
  await mkdir(outArg!, { recursive: true });
  const out = await realpath(outArg!);
  if (!outside(out)) throw new Error('Output path resolves inside the repository.');
  const credentialsPath = resolve(out, 'demo-credentials.json');
  const db = await connectDatabase().catch(() => { throw new Error('MongoDB connection failed. Run npm run db:check and verify the test configuration.'); });
  const native = db.db!;
  const runs = native.collection<Run>('demo_seed_runs');
  let claimed = false;
  let runId = '';
  let server: ReturnType<ReturnType<typeof express>['listen']> | undefined;
  const signedIn: string[] = [];
  let sessionCleanup: (() => Promise<void>) | undefined;
  try {
    // Transactions are necessary for real inventory and checkout. No fallback to unsafe standalone writes.
    const hello = await native.admin().command({ hello: 1 });
    if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('A transaction-capable MongoDB replica set or sharded cluster is required.');
    const existing = await runs.findOne({ _id: DATASET });
    let credentials: Credentials;
    if (existing) {
      credentials = JSON.parse(await readFile(credentialsPath, 'utf8')) as Credentials;
      if (credentials.dataset !== DATASET || credentials.database !== dbName || credentials.runId !== existing.runId ||
          credentials.accounts.length !== accounts.length || accounts.some(a => !credentials.accounts.some(c => c.email === emailFor(a.key) && c.key === a.key && c.role === a.role && typeof c.password === 'string' && c.password.length >= 12))) {
        throw new Error('Local demo credential file does not match this seed run.');
      }
      if (existing.state === 'completed') {
        console.log('Already completed. No records changed and no passwords reset.');
        console.log('Demo credentials: ' + credentialsPath);
        console.log(JSON.stringify(existing.summary, null, 2));
        return;
      }
      if (!resume || existing.state !== 'incomplete') throw new Error('A seed run is incomplete or still running. Do not run concurrently. For a reported incomplete run, use --resume with the original output folder.');
      const lock = await runs.updateOne({ _id: DATASET, runId: existing.runId, state: 'incomplete' }, { $set: { state: 'running', startedAt: new Date() } });
      if (lock.modifiedCount !== 1) throw new Error('Another seed process claimed the run.');
      runId = existing.runId;
      claimed = true;
    } else {
      if ((await readdir(out)).length) throw new Error('Choose an empty output folder for a new demo seed run.');
      // Never claim unrelated accounts or a separate seed run's namespace.
      if (await native.collection('auth_accounts').findOne({ $or: [{ email: { $regex: '^'+EMAIL_PREFIX } }, { 'provider.registration': { $regex: '^SC-DEMO-M12-' } }] }) ||
          await native.collection<{_id:string}>('catalog_products').findOne({ _id: { $regex: '^seed-m12-' } })) {
        throw new Error('Demo namespace already exists without a matching seed receipt. No database changes were made.');
      }
      runId = randomUUID();
      credentials = { dataset: DATASET, database: dbName!, runId, accounts: accounts.map(a => ({
        ...a, email: emailFor(a.key), password: 'Demo-' + randomBytes(18).toString('base64url') + '!a7',
      })) };
      // Exclusive create prevents overwriting a password list or silently losing access.
      await writeFile(credentialsPath, JSON.stringify(credentials, null, 2)+'\n', { mode: 0o600, flag: 'wx' });
      await runs.insertOne({ _id: DATASET, runId, state: 'running', startedAt: new Date() });
      claimed = true;
    }

    const models = inventoryModels(db);
    await ensureInventoryCollections(models);
    const auth = await createAccountStore(db);
    const catalog = await createCatalogStore(db, models);
    const pickup = await createPickupStore(db, models, auth);
    const accountIds = new Map<string,string>();
    for (const a of credentials.accounts) {
      let row = await auth.accounts.findOne({ email: a.email });
      if (row) {
        if (row.role !== a.role || row.name !== a.name || row.provider?.registration !== a.registration) {
          throw new Error('A demo account was altered: ' + a.email);
        }
      } else {
        row = await auth.addAccount({ name: a.name, email: a.email, password: a.password }, a.role,
          a.registration ? { organization: a.organization!, location: a.location!, registration: a.registration, status: 'pending', reviews: [] } : undefined);
      }
      accountIds.set(a.key,row.id);
    }
    const aid = (key: string) => {
      const id = accountIds.get(key);
      if (!id) throw new Error('Missing fixture account: '+key);
      return id;
    };
    // Use the real protected API for approvals, favorites, carts and checkout.
    const app = express();
    app.use('/auth', createAuthRouter(auth));
    app.use('/reviews', createProviderReviewRouter(db, auth, models));
    app.use('/catalog', createCatalogRouter(auth, models, catalog));
    app.use('/catalog-admin', createCatalogAdminRouter(db, auth, models, catalog));
    app.use('/cart', createCartRouter(pickup));
    app.use('/pharmacies', createPharmacyDiscoveryRouter(pickup));
    const local = await new Promise<ReturnType<typeof app.listen>>((done, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => done(listener));
      listener.once('error', reject);
    });
    server = local;
    const address = local.address();
    if (!address || typeof address === 'string') throw new Error('Unable to start local seed API.');
    const base = 'http://127.0.0.1:'+address.port;
    async function request(path: string, cookie = '', body?: unknown) {
      const response = await fetch(base+path, { method: body === undefined ? 'GET' : 'POST', headers: {
        'X-Sheba-Request':'1', ...(cookie && { cookie }), ...(body !== undefined && { 'Content-Type':'application/json' }),
      }, ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
      const value = response.status === 204 ? null : await response.json();
      if (!response.ok) throw new Error('Seed API ' + path + ' returned ' + response.status + ': ' + (value?.message ?? 'Request failed'));
      return { response, value };
    }
    const cookies = new Map<string,string>();
    async function login(key: string) {
      const prior = cookies.get(key);
      if (prior) return prior;
      const a = credentials.accounts.find(c => c.key === key)!;
      const { response } = await request('/auth/login/'+a.role, '', { email: a.email, password: a.password });
      const cookie = response.headers.get('set-cookie')?.split(';')[0];
      if (!cookie) throw new Error('No session for '+key);
      signedIn.push(cookie);
      cookies.set(key,cookie);
      return cookie;
    }
    sessionCleanup = async () => { for (const cookie of signedIn) await request('/auth/logout',cookie,{}).catch(() => undefined); };
    const admin = await login('admin');
    for (const a of accounts.filter(a => a.status && a.status !== 'pending')) {
      let status = (await auth.accounts.findById(aid(a.key)))?.provider?.status;
      if (a.status === 'suspended' && status === 'pending') {
        await request('/reviews/'+aid(a.key)+'/review',admin,{status:'approved',reason:'Synthetic demo approval'});
        status = 'approved';
      }
      if (status !== a.status) {
        if (status !== 'pending' && !(status === 'approved' && a.status === 'suspended')) throw new Error('Demo provider status changed: '+a.key);
        await request('/reviews/'+aid(a.key)+'/review',admin,{status:a.status,reason:'Synthetic demo review scenario'});
      }
    }
    console.log('Demo accounts and provider reviews ready.');

    let added = 0, reused = 0, archivedSkipped = 0;
    const ids = new Map<string,string>();
    async function catalogProduct(key: string, raw: NewMedicine) {
      const medicine = newMedicine.parse(raw);
      const identity = identityKey(medicine);
      const existing = await models.Product.findOne({ identityKey: identity, ownerPharmacyId: null }).lean();
      if (existing) {
        if (!existing.active || existing.sellingUnit !== medicine.sellingUnit) { archivedSkipped++; return null; }
        reused++;
        return existing._id;
      }
      const id = 'seed-m12-'+key;
      await db.transaction(async session => {
        await models.Product.create([{ _id:id, ...medicine, active:true, identityKey:identity, revision:1 }],{session});
        await catalog.Changes.create([{productId:id,actorId:aid('admin'),action:'create',before:null,after:{...medicine,active:true},at:new Date()}],{session});
      });
      added++;
      return id;
    }
    for (const p of products) {
      const id = await catalogProduct(p.key,p.medicine);
      if (id) ids.set(p.key,id);
    }
    const catalogCounts = { added, reused, archivedSkipped };
    const archiveId = await catalogProduct('archive',archiveMedicine);
    if (archiveId === 'seed-m12-archive') {
      const archive = await models.Product.findById(archiveId).lean();
      if (archive?.active) await request('/catalog-admin/products/'+archiveId+'/status',admin,{revision:archive.revision ?? 0,active:false,reason:'Synthetic archive scenario'});
    }
    const active = products.filter(p => ids.has(p.key));
    const core = [0,4,5,7].map(i => products[i]).filter(p => ids.has(p.key));
    for (const p of active) if (core.length < 4 && !core.includes(p)) core.push(p);
    if (core.length < 4 || active.length < 20) throw new Error('Too few active compatible catalog fixtures.');
    const rest = active.filter(p => !core.includes(p));
    const productId = (p: typeof products[number]) => ids.get(p.key)!;

    async function move(pharmacy: string, product: string, step: string, action: InventoryCommand['action'], medicine?: NewMedicine) {
      const commandId = uuid(pharmacy+':'+product+':'+step);
      if (await models.Movement.exists({pharmacyId:pharmacy,commandId})) return;
      const prior = await models.Offer.findOne({pharmacyId:pharmacy,productId:product}).lean();
      if ((action.type === 'publish' || action.type === 'add') && prior) throw new Error('Unexpected existing demo inventory entry.');
      await changeInventory(db,models,{commandId,actorId:pharmacy,pharmacyId:pharmacy,productId:product,expectedRevision:prior?.revision ?? 0,action},medicine);
    }
    for (const [i,p] of pharmacies.entries()) {
      if (p.status !== 'approved') continue;
      const pharmacyId = aid(p.key);
      if (!await pickup.Settings.exists({_id:pharmacyId})) {
        const { revision, ...settings } = pickupSettingsInput.parse({revision:0,area:p.area,address:p.address,leadTimeMinutes:p.lead,week:weekFor(p.pattern)});
        const now = new Date();
        const day = dhakaClock(new Date(now.getTime()+24*60*60_000)).dateKey;
        const closure = p.pattern === 'closure' ? closureInput.parse({
          from:dhakaInstant(day,9*60).toISOString(),to:dhakaInstant(day,21*60).toISOString(),reason:'Demo annual stocktake',
        }) : null;
        await pickup.Settings.create({_id:pharmacyId,...settings,revision:revision+1,updatedAt:now,updatedBy:pharmacyId,
          closures:closure ? [{_id:uuid(p.key+':closure'),from:new Date(closure.from),to:new Date(closure.to),reason:closure.reason}] : []});
      }
      // Four identical presentations at every shop; seven rotating presentations cover the remainder.
      const local = [...core,...Array.from({length:7},(_,j) => rest[(i*7+j)%rest.length])];
      for (const [j,item] of local.entries()) {
        const pricePoisha = Math.max(1,Math.round(item.basePrice*(85+i*5)/100));
        const openingUnits = j < 4 ? 45+i*8+j*5 : j === 4 ? 0 : j === 5 ? 3 : 18+((i*13+j*7)%70);
        await move(pharmacyId,productId(item),'publish',{type:'publish',openingUnits,pricePoisha,reorderLevel:8});
      }
      const id = productId(core[0]);
      await move(pharmacyId,id,'receipt',{type:'receipt',units:20,reason:'Demo supplier delivery'});
      await move(pharmacyId,id,'sale',{type:'walk-in-sale',units:4,reason:'Demo retail sale'});
      // Some stock is private or not listed, without title collisions or visible false offers.
      if (i < 3) {
        const medicine = newMedicine.parse(privateMedicine(i));
        await move(pharmacyId,pharmacyProductId(pharmacyId,medicine),'private',{type:'add',openingUnits:24,reorderLevel:5},medicine);
      }
      if (i === 0) {
        const removed = rest.find(item => !local.includes(item))!;
        await move(pharmacyId,productId(removed),'removed-opening',{type:'publish',openingUnits:6,pricePoisha:removed.basePrice});
        await move(pharmacyId,productId(removed),'remove',{type:'remove',reason:'Demo discontinued offer'});
        await move(pharmacyId,productId(core[1]),'price',{type:'price',pricePoisha:Math.round(core[1].basePrice*0.92),reason:'Demo price revision'});
      }
    }
    console.log('Catalog, pharmacy schedules and stock movement history ready.');

    type CartView = { version: string; pharmacy: {id:string}|null; lines: {productId:string;quantity:number;unitPricePoisha:number;status:string;priceChanged:boolean}[]; pickupSlots:string[]; pickupAt:string|null; ready:boolean };
    async function fillCart(patient: string, pharmacy: string, lines: {productId:string;quantity:number}[]) {
      const cookie = await login(patient);
      let cart = (await request('/cart',cookie)).value as CartView;
      if (cart.lines.length && (cart.pharmacy?.id !== pharmacy || cart.lines.some(l => !lines.some(w => w.productId===l.productId && w.quantity===l.quantity)))) {
        throw new Error('Unexpected existing cart for '+patient+'; no cart was cleared.');
      }
      for (const line of lines) if (!cart.lines.some(l => l.productId===line.productId)) {
        cart = (await request('/cart/items',cookie,{pharmacyId:pharmacy,...line})).value as CartView;
      }
      if (!cart.pickupAt || !cart.pickupSlots.includes(cart.pickupAt)) {
        const slot = cart.pickupSlots.find(slot => Date.parse(slot)>Date.now()+36*60*60_000) ?? cart.pickupSlots.at(-1);
        if (!slot) throw new Error('No pickup slot available.');
        cart = (await request('/cart/pickup-time',cookie,{pickupAt:slot})).value as CartView;
      }
      return cart;
    }
    for (const [i,p] of patients.entries()) {
      const cookie = await login(p.key);
      const selected = [...core.slice(0,i===0?4:2),...rest.slice(i*3,i*3+2)];
      for (const item of selected) await request('/catalog/favorites',cookie,{productId:productId(item)});
    }
    const line = (index:number,quantity:number) => ({productId:productId(core[index]),quantity});
    const checkoutScenarios = [
      {patient:'patient-03',pharmacy:0,lines:[line(0,2),line(1,3)]},
      {patient:'patient-03',pharmacy:1,lines:[line(0,4),line(2,2)]},
      {patient:'patient-03',pharmacy:2,lines:[line(3,3)]},
      {patient:'patient-05',pharmacy:3,lines:[line(0,1),line(2,2)]},
    ];
    for (const [i,s] of checkoutScenarios.entries()) {
      const checkoutId = uuid('checkout:'+i);
      if (await pickup.Orders.exists({accountId:aid(s.patient),checkoutId})) continue;
      const cart = await fillCart(s.patient,aid(pharmacies[s.pharmacy].key),s.lines);
      if (!cart.ready) throw new Error('Demo checkout cart is not ready.');
      await request('/cart/checkout',await login(s.patient),{
        checkoutId,cartVersion:cart.version,
        confirmedPrices:Object.fromEntries(cart.lines.map(l=>[l.productId,l.unitPricePoisha])),
      });
    }
    await fillCart('patient-02',aid(pharmacies[4].key),[line(0,2),line(2,3),line(3,1)]);
    const conflictPharmacy = aid(pharmacies[5].key);
    const conflictSteps = await models.Movement.exists({pharmacyId:conflictPharmacy, commandId:uuid(conflictPharmacy+':'+productId(core[0])+':cart-stock-conflict')});
    // A resume after reducing stock can reuse the existing cart without trying to add unavailable units.
    if (!conflictSteps) await fillCart('patient-04',conflictPharmacy,[line(0,5),line(1,2)]);
    await move(conflictPharmacy,productId(core[0]),'cart-stock-conflict',{type:'adjust',onHand:2,reason:'Demo stock correction after cart creation'});
    await move(conflictPharmacy,productId(core[1]),'cart-price-conflict',{type:'price',pricePoisha:Math.round(core[1].basePrice*1.7),reason:'Demo price changed after cart creation'});
    const changedCart = (await request('/cart',await login('patient-04'))).value as CartView;
    if (!changedCart.lines.some(l=>l.status==='insufficient') || !changedCart.lines.some(l=>l.priceChanged)) throw new Error('Demo cart conflict scenario did not materialize.');

    const future = doctors.map(d => ({ ...d, accountId:aid(d.key), email:emailFor(d.key), fixtureOnly:true }));
    const pharmacyIds = pharmacies.map(p=>aid(p.key));
    const patientIds = patients.map(p=>aid(p.key));
    const offers = await models.Offer.find({pharmacyId:{$in:pharmacyIds}}).lean();
    const orders = await pickup.Orders.find({accountId:{$in:patientIds}}).lean();
    const reservationSum = new Map<string,number>();
    for (const order of orders) {
      if (order.totalPoisha !== order.items.reduce((sum, item)=>sum+item.quantity*item.unitPricePoisha,0)) throw new Error('Seed order invariant failed.');
      if (!isActive(order.status)) continue; // F10: finished orders no longer hold reserved stock
      for (const line of order.items) {
        const key = order.pharmacyId+':'+line.productId;
        reservationSum.set(key,(reservationSum.get(key)??0)+line.quantity);
      }
    }
    for (const offer of offers) if (offer.onHand<offer.reserved || offer.reserved!==(reservationSum.get(offer.pharmacyId+':'+offer.productId)??0)) throw new Error('Seed reservation invariant failed.');
    const summary = {
      demoAccounts:accounts.length, approvedDoctors:doctors.filter(d=>d.status==='approved').length,
      activeCatalogExamples:active.length, newCatalogRecordsThisRun:catalogCounts.added, reusedCatalogRecordsThisRun:catalogCounts.reused, archivedOrIncompatibleSkipped:catalogCounts.archivedSkipped,
      approvedPharmacies:pharmacies.filter(p=>p.status==='approved').length, pickupPharmacies:8,
      inventoryRecords:offers.length, publishedOffers:offers.filter(o=>o.listed&&!o.removed).length,
      outOfStockOffers:offers.filter(o=>o.listed&&o.onHand===o.reserved).length,
      stockMovements:await models.Movement.countDocuments({pharmacyId:{$in:pharmacyIds}}),
      favorites:await catalog.Favorites.countDocuments({accountId:{$in:patientIds}}),
      pendingOrders:orders.length, pickupReferences:orders.map(o=>o.reference),
      reservedUnits:offers.reduce((sum,o)=>sum+o.reserved,0),
      preparedCarts:await pickup.Carts.countDocuments({accountId:{$in:patientIds},'items.0':{$exists:true}}),
      futureDoctorFixtures:future.length,
    };
    if (summary.pendingOrders!==4 || summary.preparedCarts!==2) throw new Error('Expected four pending orders and two carts.');
    // These files are test planning artifacts; F03/F06 do not yet have business schemas.
    // Keep a copy in seed metadata so later features can import without recreating provider identities.
    await writeFile(resolve(out,'future-doctor-fixtures.json'),JSON.stringify({dataset:DATASET,notice:'Synthetic F03/F06 planning fixtures only; no verified coordinates or real appointments.',doctors:future},null,2)+'\n',{mode:0o600});
    await writeFile(resolve(out,'demo-summary.json'),JSON.stringify(summary,null,2)+'\n',{mode:0o600});
    const complete = await runs.updateOne({_id:DATASET,runId,state:'running'},{$set:{state:'completed',completedAt:new Date(),summary,futureDoctorFixtures:future}});
    if (complete.modifiedCount !== 1) throw new Error('Demo seed completion receipt was not recorded.');
    claimed=false;
    console.log(JSON.stringify(summary,null,2));
    console.log('Demo data ready. Credentials and receipt: '+out);
  } catch (error) {
    if (claimed) await runs.updateOne({_id:DATASET,runId,state:'running'},{$set:{state:'incomplete'}}).catch(()=>undefined);
    // Do not print a MongoDB URI, provider credentials, or the account password file.
    const message = error instanceof Error ? error.message : 'Unexpected seed failure';
    console.error('Demo seed stopped: '+message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi,'[redacted database URI]'));
    process.exitCode=1;
  } finally {
    if (sessionCleanup) await sessionCleanup();
    if (server) await new Promise<void>(done=>server!.close(()=>done()));
    await db.close();
  }
}
