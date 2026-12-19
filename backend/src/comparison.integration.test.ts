import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { connectDatabase } from './database.ts';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { seedDemo, demoActor, demoProduct } from './fixtures.ts';
import { inventoryModels, ensureInventoryCollections } from './models.ts';
import { changeInventory } from './inventory.ts';
import { createPickupStore, createPharmacyDiscoveryRouter } from './pickup.ts';
import { compareMedicine, createComparisonRouter, createComparisonStore } from './comparison.ts';
import { comparisonCriteria } from './comparison-rules.ts';
import { batchDate } from './batch-rules.ts';

test('F11 compares current exact public offers, validates units and participation, and saves private criteria', async()=>{
  const uri=process.env.SHEBA_TEST_URI;
  if(!uri||!/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri))throw new Error('Use an isolated loopback replica set.');
  const db=await connectDatabase(uri,'sheba_care_compare_it_'+randomUUID().slice(0,8));
  try {
    const models=inventoryModels(db), accounts=await createAccountStore(db);
    await ensureInventoryCollections(models);await seedDemo(models);
    const pickup=await createPickupStore(db,models,accounts), Saved=await createComparisonStore(db);
    const week=Array.from({length:7},(_,day)=>({day,open:{start:'00:00',end:'24:00'},pickup:[{start:'00:00',end:'24:00'}]}));
    const setHours=async(id:string,area:string)=>pickup.Settings.create({_id:id,area,address:'Synthetic public address',leadTimeMinutes:15,week,closures:[],revision:1,updatedAt:new Date(),updatedBy:'fixture'});
    async function pharmacy(id:string,price:number,onHand:number,area:string,options: { active?:boolean; verified?:boolean; participating?:boolean; listed?:boolean; productId?:string; reserved?:number }={}) {
      if(id!==demoActor.pharmacyId) await models.Pharmacy.create({_id:id,name:'Test '+id,verified:options.verified??true,active:options.active??true});
      if(options.participating!==false) await setHours(id,area);
      return models.Offer.create({pharmacyId:id,productId:options.productId??demoProduct,pricePoisha:price,onHand,reserved:options.reserved??0,revision:1,listed:options.listed??true,updatedAt:new Date()});
    }
    const first=await pharmacy(demoActor.pharmacyId,150,20,'Dhanmondi',{reserved:3});
    const second=await pharmacy('second',120,6,'Mirpur');
    const third=await pharmacy('third',100,0,'Mirpur');
    const product=await models.Product.findById(demoProduct).lean();assert.ok(product);
    await models.Product.create({...product,_id:'incompatible',sellingUnit:'strip',ownerPharmacyId:'fourth'});
    const fourth=await pharmacy('fourth',50,30,'Mirpur',{productId:'incompatible'});
    await models.Product.create({...product,_id:'different-strength',strength:'250 mg',ownerPharmacyId:'distractor'});
    await pharmacy('distractor',1,5,'Mirpur',{productId:'different-strength'});
    await pharmacy('unlisted',1,5,'Mirpur',{listed:false});
    await pharmacy('inactive',1,5,'Mirpur',{active:false});
    await pharmacy('unverified',1,5,'Mirpur',{verified:false});
    await pharmacy('no-pickup',1,5,'Mirpur',{participating:false});
    await pharmacy('no-window',1,5,'Mirpur');
    await pickup.Settings.updateOne({_id:'no-window'},{$set:{week:week.map(day=>({...day,pickup:[]}))}});
    const app=express();
    app.use('/auth',createAuthRouter(accounts));
    app.use('/pharmacies',createPharmacyDiscoveryRouter(pickup));
    app.use(createComparisonRouter(accounts,models,pickup,Saved));
    const server=app.listen(0,'127.0.0.1');
    try {
      await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');
      const base='http://127.0.0.1:'+address.port;
      async function call(path:string,status:number,cookie='',body?:object,method?:string) {
        const res=await fetch(base+path,{method:method??(body?'POST':'GET'),headers:{Cookie:cookie,'Content-Type':'application/json','X-Sheba-Request':'1'},...(body&&{body:JSON.stringify(body)})});
        const data=res.status===204?null:await res.json();assert.equal(res.status,status,path+' '+JSON.stringify(data));
        return {data,cookie:res.headers.get('set-cookie')?.split(';')[0]??''};
      }
      const url='/catalog/products/'+demoProduct+'/comparison';
      const compare=async(q='')=>(await call(url+q,200)).data;
      let data=await compare();assert.equal(data.total,4);
      assert.deepEqual(data.offers.map((x:any)=>x.pharmacyId),['third','second',demoActor.pharmacyId,'fourth']);
      assert.deepEqual(data.offers.map((x:any)=>x.available),[0,6,17,30]);
      assert.deepEqual(data.offers.map((x:any)=>x.comparable),[true,true,true,false]);
      assert.equal(data.lowestAvailablePricePoisha,120);assert.equal(data.comparableInStock,2);
      assert.equal(data.offers.some((x:any)=>'reserved'in x||'ownerPharmacyId'in x||'batchSummary'in x),false);
      assert.equal((await compare('?area=mirpur&stock=in-stock')).total,2);
      assert.equal((await compare('?stock=out-of-stock')).total,1);
      assert.equal((await compare('?sort=price-desc')).offers[0].pharmacyId,demoActor.pharmacyId);
      assert.equal((await compare('?sort=stock-desc')).offers[0].pharmacyId,demoActor.pharmacyId);
      assert.equal((await compare('?selected='+second.id)).total,1);
      assert.equal((await compare('?page=2')).offers.length,0);
      assert.equal((await call('/pharmacies/'+demoActor.pharmacyId+'/offers',200)).data.offers[0].available,17);
      await call(url+'?sort=bad',400);await call('/catalog/products/incompatible/comparison',404);
      await call('/saved-comparisons',401);
      const patient=async(email:string)=>(await call('/auth/signup',201,'',{name:'Test Patient',email,password:'TestOnly12345!'})).cookie;
      const a=await patient('a-f11@example.test'), b=await patient('b-f11@example.test');
      const save={productId:demoProduct,criteria:{selected:[second.id,first.id],sort:'price-desc',stock:'in-stock',area:''}};
      await call('/saved-comparisons',204,a,save);await call('/saved-comparisons',204,a,save);
      await call('/saved-comparisons',409,a,{productId:demoProduct,criteria:{selected:['f'.repeat(24)]}});
      await call('/saved-comparisons',400,a,{...save,accountId:'other'});
      const list=async(cookie:string)=>(await call('/saved-comparisons',200,cookie)).data.comparisons;
      assert.equal((await list(a)).length,1);assert.equal((await list(b)).length,0);
      const saved=(await list(a))[0];assert.equal(saved.criteria.selected.length,2);assert.equal(saved.pricePoisha,undefined);
      await call('/saved-comparisons/'+saved._id,204,b,undefined,'DELETE');assert.equal((await list(a)).length,1);
      // Actual inventory change service: the same persisted balance and audit feed F11.
      await changeInventory(db,models,{...demoActor,productId:demoProduct,commandId:randomUUID(),expectedRevision:1,action:{type:'price',pricePoisha:90}});
      data=await compare();assert.equal(data.lowestAvailablePricePoisha,90);
      // Synthetic tracked batch represents active, held, expired and quarantined quantities.
      await models.Offer.updateOne({_id:first._id},{$set:{batchManaged:true,onHand:20,reserved:3}});
      const now=new Date(), today=batchDate(now), yesterday=batchDate(new Date(now.getTime()-86400000)), tomorrow=batchDate(new Date(now.getTime()+86400000));
      const batch=(id:string,quantity:number,reserved:number,expiryDate:string,quarantined:boolean)=>({_id:id,pharmacyId:demoActor.pharmacyId,productId:demoProduct,batchNumber:id,quantity,reserved,expiryDate,quarantined,revision:1,updatedAt:now});
      await models.Batch.create([batch('eligible',10,3,today,false),batch('expired',4,0,yesterday,false),batch('quarantined',6,0,tomorrow,true)]);
      data=await compare();assert.equal(data.offers.find((x:any)=>x.pharmacyId===demoActor.pharmacyId).available,7);
      assert.equal((await pickup.liveOffers(demoActor.pharmacyId)).get(demoProduct)?.available,7);
      const future=await compareMedicine(models,pickup,demoProduct,comparisonCriteria.parse({}),1,new Date(now.getTime()+86400000));
      assert.equal(future?.offers.find(x=>x.pharmacyId===demoActor.pharmacyId)?.available,0);
      await models.Batch.updateOne({_id:'eligible'},{$set:{quarantined:true}});
      assert.equal((await compare()).offers.find((x:any)=>x.pharmacyId===demoActor.pharmacyId).available,0);
      await models.Offer.updateOne({_id:second._id},{$set:{listed:false}});
      data=await compare('?selected='+saved.criteria.selected.join(','));
      assert.equal(data.missingSelected,1);assert.equal(data.total,1);
      assert.equal(data.offers[0].pricePoisha,90);assert.equal(data.offers[0].available,0);
      await models.Pharmacy.updateOne({_id:'fourth'},{$set:{active:false}});
      assert.equal((await compare()).offers.some((x:any)=>x._id===fourth.id),false);
      await call('/saved-comparisons/'+saved._id,204,a,undefined,'DELETE');assert.equal((await list(a)).length,0);
    } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
  } finally {await db.dropDatabase();await db.close();}
});
