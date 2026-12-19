import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { connectDatabase } from './database.ts';
import { demoActor, demoProduct, seedDemo } from './fixtures.ts';
import { changeInventory, listComparablePublicOffers, listPublicOffers } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';
import { createCartRouter, createPharmacyDiscoveryRouter, createPharmacyPickupRouter, createPickupOrderRouter, createPickupStore } from './pickup.ts';
import { createOperatorInventoryRouter } from './operator-inventory.ts';
import { batchDate } from './batch-rules.ts';

test('F08 tracks batches, preserves legacy holds, enforces FEFO and expiry across F01/F05, and rolls back audit failures', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const db = await connectDatabase(uri, 'sheba_care_batch_it_' + randomUUID().slice(0,8));
  try {
    const models = inventoryModels(db), accounts = await createAccountStore(db);
    await ensureInventoryCollections(models); await seedDemo(models);
    const inventory = async (action: object, revision: number) => changeInventory(db, models, { ...demoActor, productId:demoProduct, commandId:randomUUID(), expectedRevision:revision,action });
    await inventory({type:'publish',openingUnits:100,pricePoisha:135},0);
    const operator = await accounts.addAccount({name:'Batch Operator',email:'batch@example.test',password:'TestOnly12345!'},'pharmacy',
      {organization:'Test Pharmacy',registration:'TEST123',status:'approved',location:'Test area',reviews:[]});
    await models.Membership.create({pharmacyId:demoActor.pharmacyId,actorId:operator._id.toString(),active:true});
    const other = await accounts.addAccount({name:'Other Pharmacy',email:'other@example.test',password:'TestOnly12345!'},'pharmacy',
      {organization:'Other',registration:'TEST456',status:'approved',location:'Test area',reviews:[]});
    await models.Pharmacy.create({_id:'other-pharmacy',name:'Other',verified:true,active:true});
    await models.Membership.create({pharmacyId:'other-pharmacy',actorId:other._id.toString(),active:true});
    await changeInventory(db,models,{actorId:other._id.toString(),pharmacyId:'other-pharmacy',productId:demoProduct,commandId:randomUUID(),expectedRevision:0,action:{type:'publish',openingUnits:10,pricePoisha:150}});
    const pickup = await createPickupStore(db,models,accounts), app = express();
    app.use('/auth',createAuthRouter(accounts));app.use('/inventory',createOperatorInventoryRouter(db,accounts,models));
    app.use('/cart',createCartRouter(pickup));app.use('/pharmacies',createPharmacyDiscoveryRouter(pickup));app.use('/pharmacy-pickup',createPharmacyPickupRouter(pickup));app.use('/pickup-orders',createPickupOrderRouter(pickup));
    const server=app.listen(0,'127.0.0.1');
    try {
      await once(server,'listening');const address=server.address();assert.ok(address && typeof address!=='string');
      const base='http://127.0.0.1:'+address.port;
      async function call(path:string,cookie='',body?:object,status?:number) {
        const res=await fetch(base+path,{method:body?'POST':'GET',headers:{Cookie:cookie,'Content-Type':'application/json','X-Sheba-Request':'1'},...(body&&{body:JSON.stringify(body)})});
        const data=await res.json();
        if(status!==undefined)assert.equal(res.status,status,path+' '+JSON.stringify(data));
        return {status:res.status,data,cookie:res.headers.get('set-cookie')?.split(';')[0]??''};
      }
      const ph=(await call('/auth/login/pharmacy','',{email:'batch@example.test',password:'TestOnly12345!'},200)).cookie;
      const otherPh=(await call('/auth/login/pharmacy','',{email:'other@example.test',password:'TestOnly12345!'},200)).cookie;
      const a=(await call('/auth/signup','',{name:'Legacy Patient',email:'legacy@example.test',password:'TestOnly12345!'},201)).cookie;
      const b=(await call('/auth/signup','',{name:'Tracked Patient',email:'tracked@example.test',password:'TestOnly12345!'},201)).cookie;
      const c=(await call('/auth/signup','',{name:'Race Patient',email:'race@example.test',password:'TestOnly12345!'},201)).cookie;
      const week=Array.from({length:7},(_,day)=>({day,open:{start:'00:00',end:'24:00'},pickup:[{start:'00:00',end:'24:00'}]}));
      await call('/pharmacy-pickup/settings',ph,{revision:0,area:'Dhaka',address:'Test address',leadTimeMinutes:15,week},200);
      const slots=(await call('/pharmacies/'+demoActor.pharmacyId,'',undefined,200)).data.pickupSlots;
      async function cart(cookie:string,quantity:number) {
        await call('/cart/items',cookie,{pharmacyId:demoActor.pharmacyId,productId:demoProduct,quantity},200);
        const result=await call('/cart/pickup-time',cookie,{pickupAt:slots[0]},200);
        return {checkoutId:randomUUID(),cartVersion:result.data.version,confirmedPrices:{[demoProduct]:135}};
      }
      const legacy=await call('/cart/checkout',a,await cart(a,10),201);
      assert.equal(legacy.data.order.items[0].batchAllocations,undefined);
      const legacyStored=await pickup.Orders.findOne({reference:legacy.data.order.reference}).lean();assert.equal(legacyStored?.items[0].legacyUnbatchedUnits,10);
      // Simulate a pre-F08 order whose batch metadata does not exist.
      await db.collection('pickup_orders').updateOne({reference:legacyStored!.reference},{$unset:{'items.0.legacyUnbatchedUnits':'','items.0.batchAllocations':''}});
      const view=async()=>(await call('/inventory/batches?product='+demoProduct,ph,undefined,200)).data;
      let v=await view();assert.equal(v.totals.unassigned,100);assert.equal(v.pending.legacy,10);assert.equal(v.totals.available,90);
      await call('/inventory/batches?product='+demoProduct,a,undefined,403);
      const command=(action:object,revision:number)=>({productId:demoProduct,commandId:randomUUID(),expectedRevision:revision,action});
      const change=async(action:object,status=200)=>call('/inventory/batches',ph,command(action,(await view()).offer.revision),status);
      const enable=command({type:'batch-enable',reason:'Reviewed recorded stock'},v.offer.revision);
      await call('/inventory/batches',ph,enable,200);assert.equal((await call('/inventory/batches',ph,enable,200)).data.replayed,true);
      v=await view();assert.equal(v.offer.onHand,100);assert.equal(v.totals.available,0);
      const dateAfter=(n:number)=>batchDate(new Date(Date.parse(batchDate()+'T00:00:00+06:00')+n*86400000));
      const today=batchDate(), soon=dateAfter(2), later=dateAfter(90), past=dateAfter(-1);
      const register=(batchNumber:string,quantity:number,expiryDate:string,source='reconcile')=>({type:'batch-register',batchNumber,quantity,expiryDate,source,reason:'Verified printed batch label'});
      await change(register('First',60,soon));v=await view();assert.equal(v.offer.onHand,100);assert.equal(v.totals.available,60);assert.equal(v.totals.unassigned,40);
      await change(register('Too many',31,later),422);
      await change(register('Expired',20,past));await change(register('Today',10,today));
      const receipt=command(register('Later',30,later,'receipt'),(await view()).offer.revision);
      await call('/inventory/batches',ph,receipt,200);assert.equal((await call('/inventory/batches',ph,receipt,200)).data.replayed,true);
      await change(register(' later ',1,later,'receipt'),409);
      v=await view();const laterBatch=v.batches.find((x:any)=>x.batchNumber==='LATER');
      await change({type:'batch-receive',batchId:laterBatch._id,expectedBatchRevision:laterBatch.revision,quantity:5,reason:'Additional receipt of same batch'});
      v=await view();assert.equal(v.offer.onHand,135);
      await change({type:'batch-correct',batchId:laterBatch._id,expectedBatchRevision:v.batches.find((x:any)=>x.batchNumber==='LATER').revision,quantity:30,expiryDate:later,reason:'Documented count correction'});
      v=await view();assert.equal(v.offer.onHand,130);assert.equal(v.totals.unassigned,10);assert.equal(v.totals.unassignedReserved,10);
      assert.equal(v.totals.available,100);assert.equal(v.totals.expired,20);
      const publicCount=async(now?:Date)=>(await listPublicOffers(models,{patterns:[],limit:10},now)).find(x=>x.pharmacyName==='Example Pharmacy (demo)')?.available;
      assert.equal(await publicCount(),100);
      assert.equal(await publicCount(new Date(dateAfter(1)+'T00:00:00+06:00')),90);
      assert.equal((await listComparablePublicOffers(models,[],5)).offers.find(x=>x.pharmacyName==='Example Pharmacy (demo)')?.available,100);
      assert.equal((await pickup.liveOffers(demoActor.pharmacyId)).get(demoProduct)?.available,100);
      assert.equal((await call('/inventory',ph,undefined,200)).data.offers[0].available,100);
      const tomorrowSlot=slots.find((slot:string)=>batchDate(new Date(slot))===dateAfter(1));
      assert.ok(tomorrowSlot);
      await call('/cart/items',c,{pharmacyId:demoActor.pharmacyId,productId:demoProduct,quantity:100},200);
      const tomorrowCart=await call('/cart/pickup-time',c,{pickupAt:tomorrowSlot},200);
      assert.equal(tomorrowCart.data.lines[0].available,90);
      assert.equal(tomorrowCart.data.ready,false);
      const blockedCheckout=await call('/cart/checkout',c,{checkoutId:randomUUID(),cartVersion:tomorrowCart.data.version,confirmedPrices:{[demoProduct]:135}},422);
      assert.equal(blockedCheckout.data.code,'stock');
      await call('/cart/clear',c,{},200);
      const todayBatch=v.batches.find((x:any)=>x.batchNumber==='TODAY');
      const affect=(type:string,batch:any,more={})=>({type,batchId:batch._id,expectedBatchRevision:batch.revision,reason:'Verified test stock condition',...more});
      // Quarantining today's lot immediately excludes it; expiry prevents release of expired lots.
      await change(affect('batch-quarantine',todayBatch));assert.equal(await publicCount(),90);
      v=await view();const currentToday=v.batches.find((x:any)=>x.batchNumber==='TODAY');
      await change(affect('batch-release',currentToday));assert.equal(await publicCount(),100);
      const expired=v.batches.find((x:any)=>x.batchNumber==='EXPIRED');
      await change(affect('batch-quarantine',expired));
      await change(affect('batch-release',(await view()).batches.find((x:any)=>x.batchNumber==='EXPIRED')),422);
      const foreignRev=(await call('/inventory/batches?product='+demoProduct,otherPh,undefined,200)).data.offer.revision;
      await call('/inventory/batches',otherPh,command(affect('batch-quarantine',todayBatch),foreignRev),422);
      await call('/inventory/batches',otherPh,command({type:'batch-enable',reason:'Review other pharmacy stock'},foreignRev),200);
      await call('/inventory/batches',otherPh,command(affect('batch-quarantine',todayBatch),foreignRev+1),404);
      await call('/inventory/batches',otherPh,command(register('Other lot',10,later),foreignRev+1),200);
      const otherActor={actorId:other._id.toString(),pharmacyId:'other-pharmacy'};
      await changeInventory(db,models,{...otherActor,productId:demoProduct,commandId:randomUUID(),expectedRevision:foreignRev+2,action:{type:'remove',reason:'Test safe removal of unreserved lots'}});
      assert.equal((await models.Batch.findOne({pharmacyId:'other-pharmacy'}).lean())?.quantity,0);
      const readded=await changeInventory(db,models,{...otherActor,productId:demoProduct,commandId:randomUUID(),expectedRevision:foreignRev+3,action:{type:'publish',openingUnits:5,pricePoisha:150}});
      assert.equal(readded.balance.batchManaged,true);assert.equal((await listPublicOffers(models)).find(x=>x.pharmacyName==='Other')?.available,0);
      // F01 sale consumes today's stock first. Checkout then allocates the first valid later lot.
      await assert.rejects(inventory({type:'receipt',units:1},(await view()).offer.revision),/Batches/);
      await inventory({type:'walk-in-sale',units:10},(await view()).offer.revision);
      assert.equal((await view()).batches.find((x:any)=>x.batchNumber==='TODAY').quantity,0);
      const checked=await call('/cart/checkout',b,await cart(b,15),201);
      let order=await pickup.Orders.findOne({reference:checked.data.order.reference}).lean();assert.ok(order);
      const first=(await view()).batches.find((x:any)=>x.batchNumber==='FIRST');
      assert.deepEqual(order.items[0].batchAllocations?.map(({batchId,units})=>({batchId,units})),[{batchId:first._id,units:15}]);
      assert.equal((await call('/pickup-orders/'+order.reference,b,undefined,200)).data.order.items[0].batchAllocations,undefined);
      await change(affect('batch-correct',first,{quantity:14,expiryDate:soon}),422);
      await change(affect('batch-quarantine',first));v=await view();assert.equal(v.totals.blockedReserved,15);assert.equal(v.totals.available,30);
      assert.equal(v.offer.reserved,25);assert.equal(v.totals.unassignedReserved,10);
      // Race a sale and checkout for the sole eligible lot: they cannot both win.
      const raceBody=await cart(c,30), rev=(await view()).offer.revision;
      const race=await Promise.allSettled([inventory({type:'walk-in-sale',units:30},rev), call('/cart/checkout',c,raceBody)]);
      const success=(race[0].status==='fulfilled'?1:0)+(race[1].status==='fulfilled'&&race[1].value.status===201?1:0);
      assert.equal(success,1);assert.equal(await publicCount(),0);
      v=await view();assert.equal(v.totals.valid,true);
      assert.ok((await call('/inventory/history?product='+demoProduct+'&batchOnly=1',ph,undefined,200)).data.movements.some((m:any)=>m.batchChanges?.length));
      assert.equal(await models.Movement.countDocuments({commandId:receipt.commandId}),1);
      assert.equal((await listPublicOffers(models,{patterns:[],limit:10,inStockOnly:true})).length,0);
      await assert.rejects(inventory({type:'walk-in-sale',units:1},v.offer.revision),/eligible/);
      await assert.rejects(inventory({type:'clear',reason:'Do not erase reservations'},v.offer.revision),/reservations/);
      // Audit failure must undo batch + offer updates, not just the aggregate.
      await db.db!.command({collMod:models.Movement.collection.name,validator:{action:{$exists:false}}});
      const before=v.offer;
      const failed=await change(register('Rollback',2,later,'receipt'),503);assert.equal(failed.status,503);
      assert.equal(await models.Batch.countDocuments({batchNumber:'ROLLBACK'}),0);
      assert.deepEqual((await view()).offer,before);
    } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  } finally {try{await db.dropDatabase();}finally{await db.close();}}
});
