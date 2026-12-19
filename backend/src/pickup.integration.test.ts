import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { connectDatabase } from './database.ts';
import { seedDemo, demoActor, demoProduct } from './fixtures.ts';
import { changeInventory, listPublicOffers } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';
import { createCartRouter, createPharmacyDiscoveryRouter, createPharmacyPickupRouter, createPickupOrderRouter, createPickupStore } from './pickup.ts';

test('checkout reserves stock atomically, enforces cart version, rejects duplicate effects and protects pending slots', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const db = await connectDatabase(uri, 'sheba_care_pickup_it_' + randomUUID().slice(0, 8));
  try {
    const models = inventoryModels(db);
    const accounts = await createAccountStore(db);
    await ensureInventoryCollections(models);
    await seedDemo(models);
    await changeInventory(db, models, { ...demoActor, productId: demoProduct, commandId: randomUUID(), expectedRevision: 0,
      action: { type: 'publish', openingUnits: 5, pricePoisha: 135 } });
    const operator = await accounts.addAccount({ name: 'Test pharmacy', email: 'ph@example.test', password: 'TestOnly12345!' }, 'pharmacy',
      { organization: 'Test Pharmacy', registration: 'TEST123', status: 'approved', location: 'Test area', reviews: [] });
    await models.Membership.create({ pharmacyId: demoActor.pharmacyId, actorId: operator._id.toString(), active: true });
    const pickup = await createPickupStore(db, models, accounts);
    const app = express();
    app.use('/auth', createAuthRouter(accounts)); app.use('/cart', createCartRouter(pickup));
    app.use('/pharmacies', createPharmacyDiscoveryRouter(pickup)); app.use('/pickup-orders', createPickupOrderRouter(pickup)); app.use('/pharmacy-pickup', createPharmacyPickupRouter(pickup));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const base = 'http://127.0.0.1:' + address.port;
      async function call(path: string, cookie = '', body?: object, status?: number) {
        const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, 'X-Sheba-Request': '1', 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
        if (status !== undefined) assert.equal(response.status, status, path);
        return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '', data: response.status === 204 ? null : await response.json() };
      }
      const ph = (await call('/auth/login/pharmacy','',{ email:'ph@example.test',password:'TestOnly12345!' },200)).cookie;
      const a = (await call('/auth/signup','',{name:'Test A',email:'a@example.test',password:'TestOnly12345!'},201)).cookie;
      const b = (await call('/auth/signup','',{name:'Test B',email:'b@example.test',password:'TestOnly12345!'},201)).cookie;
      const week = Array.from({length:7},(_,day)=>({day,open:{start:'00:00',end:'24:00'},pickup:[{start:'00:00',end:'24:00'}]}));
      await call('/pharmacy-pickup/settings',ph,{revision:0,area:'Dhaka',address:'Test address',leadTimeMinutes:15,week},200);
      const pharmacy = (await call('/pharmacies/'+demoActor.pharmacyId,'',undefined,200)).data;
      assert.ok(pharmacy.pickupSlots.length);
      const add = {pharmacyId:demoActor.pharmacyId,productId:demoProduct,quantity:4};
      await call('/cart/items',a,add,200);await call('/cart/items',b,add,200);
      const cartA = (await call('/cart/pickup-time',a,{pickupAt:pharmacy.pickupSlots[0]},200)).data;
      const cartB = (await call('/cart/pickup-time',b,{pickupAt:pharmacy.pickupSlots[0]},200)).data;
      await call('/cart/checkout',a,{checkoutId:randomUUID(),cartVersion:randomUUID(),confirmedPrices:{[demoProduct]:135}},409);
      await call('/cart/checkout',a,{checkoutId:randomUUID(),cartVersion:cartA.version,confirmedPrices:{[demoProduct]:120}},409);
      const bodyA = {checkoutId:randomUUID(),cartVersion:cartA.version,confirmedPrices:{[demoProduct]:135}};
      const bodyB = {checkoutId:randomUUID(),cartVersion:cartB.version,confirmedPrices:{[demoProduct]:135}};
      const results = await Promise.all([call('/cart/checkout',a,bodyA),call('/cart/checkout',b,bodyB)]);
      assert.deepEqual(results.map(r=>r.status).sort(),[201,422]);
      const won = results[0].status === 201 ? {cookie:a,body:bodyA,order:results[0].data.order} : {cookie:b,body:bodyB,order:results[1].data.order};
      const lost = results[0].status === 201 ? b : a;
      assert.equal((await listPublicOffers(models))[0].available,1);
      const offer=await models.Offer.findOne({productId:demoProduct}).lean();assert.equal(offer?.reserved,4);assert.equal(offer?.onHand,5);
      assert.equal(await models.Movement.countDocuments({'action.type':'pickup-reservation'}),1);
      assert.equal(await pickup.Orders.countDocuments(),1);
      const replay=await call('/cart/checkout',won.cookie,won.body,200);assert.equal(replay.data.order.reference,won.order.reference);
      await call('/cart/checkout',won.cookie,{...won.body,cartVersion:randomUUID()},409);
      await call('/pickup-orders/'+won.order.reference,lost,undefined,404);
      await call('/pharmacy-pickup/settings',ph,{revision:1,area:'Dhaka',address:'Test address',leadTimeMinutes:15,week:week.map(day=>({...day,open:null,pickup:[]}))},409);
      await call('/pharmacy-pickup/closures',ph,{from:won.order.pickupAt,to:new Date(Date.parse(won.order.pickupAt)+30*60000).toISOString(),reason:'Test holiday'},409);
      await assert.rejects(changeInventory(db,models,{...demoActor,productId:demoProduct,commandId:randomUUID(),expectedRevision:2,action:{type:'walk-in-sale',units:2}}),/available/);
      assert.equal((await call('/cart',lost,undefined,200)).data.lines.length,1);
    } finally { await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
  } finally {try {await db.dropDatabase();}finally{await db.close();}}
});
