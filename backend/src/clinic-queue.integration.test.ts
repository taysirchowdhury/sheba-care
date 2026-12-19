import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore } from './auth.ts';
import { connectDatabase } from './database.ts';
import { createConsultationSchedules } from './doctor-schedule.ts';
import { createAppointments } from './appointments.ts';
import { createClinicQueue } from './clinic-queue.ts';
import { codeDigest } from './clinic-queue-rules.ts';

test('F12 walk-ins, races, private positions, audited queue transitions and appointment check-in are transactional',async()=>{
  const uri=process.env.SHEBA_TEST_URI;
  if(!uri||!/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri))throw new Error('Use an isolated loopback replica set.');
  const db=await connectDatabase(uri,'sheba_care_queue_it_'+randomUUID().slice(0,8));
  try {
    const accounts=await createAccountStore(db);
    let now=new Date('2030-01-05T02:30:00.000Z');
    async function user(name:string,role:'doctor'|'patient',status:'approved'|'pending'='approved',practice=true) {
      const account=await accounts.accounts.create({name,email:name+'@example.test',passwordHash:'unused',role,
        ...(role==='doctor'&&{provider:{organization:name+' Clinic',location:'Dhaka',registration:name,status,reviews:[]},
          ...(practice&&{doctorPractice:{clinic:name+' Clinic',specialty:'Dermatology',area:'Dhaka',address:'Synthetic address',feePoisha:50000,active:true,revision:1,
            location:{type:'Point',coordinates:[90.38,23.75]},matchKind:'building',confirmedAddress:'Synthetic address',updatedAt:now}})})});
      const token=randomBytes(32).toString('base64url');
      await accounts.sessions.create({_id:createHash('sha256').update(token).digest('hex'),accountId:account.id,expiresAt:new Date(Date.now()+600_000)});
      return {id:account.id,cookie:'sheba_session='+token,name};
    }
    const doc=await user('QueueDoctor','doctor'),other=await user('OtherDoctor','doctor'),pending=await user('PendingDoctor','doctor','pending'),unconfigured=await user('NoPractice','doctor','approved',false);
    const a=await user('QueuePatientA','patient'),b=await user('QueuePatientB','patient'),c=await user('QueuePatientC','patient'),d=await user('QueuePatientD','patient');
    const schedules=await createConsultationSchedules(db,accounts,()=>now);
    const bookings=await createAppointments(db,accounts,schedules,()=>now);
    const queue=await createClinicQueue(db,accounts,bookings,()=>now);
    const app=express();
    app.use('/schedule',schedules.doctor);app.use('/availability',schedules.availability);app.use('/appointments',bookings.patient);app.use('/doctor-appointments',bookings.doctor);
    app.use('/clinic-sessions',queue.doctor);app.use('/clinic-queue',queue.patient);
    const server=app.listen(0,'127.0.0.1');
    try {
      await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');
      const base='http://127.0.0.1:'+address.port;
      async function call(path:string,cookie='',body?:object,method=body?'POST':'GET') {
        const response=await fetch(base+path,{method,headers:{Cookie:cookie,...(body&&{'Content-Type':'application/json','X-Sheba-Request':'1'})},...(body&&{body:JSON.stringify(body)})});
        return {status:response.status,body:await response.json()};
      }
      const open=()=>({requestKey:randomUUID()});
      assert.equal((await call('/clinic-sessions')).status,401);
      assert.equal((await call('/clinic-sessions',a.cookie,open())).status,403);
      assert.equal((await call('/clinic-sessions',pending.cookie,open())).status,403);
      assert.equal((await call('/clinic-sessions',unconfigured.cookie,open())).status,409);
      assert.equal((await call('/clinic-queue',doc.cookie)).status,403);
      const openInput=open();
      const opening=await Promise.all([call('/clinic-sessions',doc.cookie,openInput),call('/clinic-sessions',doc.cookie,openInput)]);
      assert.deepEqual(opening.map(x=>x.status).sort(),[200,201]);
      const id=opening[0].body.sessionId;assert.equal(opening[1].body.sessionId,id);
      assert.equal((await call('/clinic-sessions',doc.cookie,open())).status,409);
      const path='/clinic-sessions/'+id;
      const detail=async()=>(await call(path,doc.cookie)).body;
      assert.equal((await call(path,other.cookie)).status,404);
      assert.equal((await call(path+'/events',other.cookie)).status,404);
      const pass=async(cookie:string)=>{const result=await call('/clinic-queue/pass',cookie,{});assert.equal(result.status,201);return result.body.code as string;};
      const walk=(code:string)=>({source:'walk-in',code,requestKey:randomUUID()});
      const codeA=await pass(a.cookie), codeB=await pass(b.cookie), codeC=await pass(c.cookie);
      assert.equal((await queue.Passes.findById(a.id).lean())?.digest,codeDigest(codeA));
      assert.equal(JSON.stringify(await queue.Passes.findById(a.id).lean()).includes(codeA),false);
      const inputA=walk(codeA),inputB=walk(codeB);
      const admissions=await Promise.all([call(path+'/tokens',doc.cookie,inputA),call(path+'/tokens',doc.cookie,inputB)]);
      assert.deepEqual(admissions.map(x=>x.status),[201,201]);
      assert.equal((await call(path+'/tokens',doc.cookie,inputA)).status,200);
      assert.equal((await call(path+'/tokens',doc.cookie,{...inputA,code:codeB})).status,409);
      assert.equal((await call(path+'/tokens',doc.cookie,walk(codeA))).status,409);
      const anotherA=await pass(a.cookie);
      assert.equal((await call(path+'/tokens',doc.cookie,walk(anotherA))).status,409);
      assert.ok(await queue.Passes.findById(a.id).lean(),'duplicate rejection must not consume replacement code');
      assert.equal((await call(path+'/tokens',other.cookie,walk(codeC))).status,404);
      assert.equal((await call(path+'/tokens',doc.cookie,walk(codeC))).status,201);
      let rows=(await detail()).tokens;
      assert.deepEqual(rows.map((t:any)=>t.number),[1,2,3]);assert.equal(await queue.Tokens.countDocuments({sessionId:id}),3);
      assert.equal(await bookings.Appointments.countDocuments(),0,'walk-ins require no appointment');
      const aView=(await call('/clinic-queue',a.cookie)).body.active;
      assert.equal(aView.length,1);assert.equal(aView[0].ahead,aView[0].number-1);
      assert.equal(aView[0].patientName,undefined);assert.equal(aView[0].patientId,undefined);assert.equal(aView[0].session.issued,undefined);
      assert.equal((await call('/clinic-queue',d.cookie)).body.active.length,0);
      assert.equal((await call(path+'/close',doc.cookie,{requestKey:randomUUID(),expectedRevision:(await detail()).session.revision})).status,409);
      const mutation=(token:any,action:string,extra={})=>({action,expectedRevision:token.revision,requestKey:randomUUID(),...extra});
      const act=async(token:any,action:string,extra={})=>call(path+'/tokens/'+token.id,doc.cookie,mutation(token,action,extra));
      assert.equal((await act(rows[1],'call')).status,409);
      assert.equal((await act(rows[0],'complete')).status,409);
      const callInput=mutation(rows[0],'call');
      assert.equal((await call(path+'/tokens/'+rows[0].id,doc.cookie,callInput)).status,200);
      assert.equal((await call(path+'/tokens/'+rows[0].id,doc.cookie,callInput)).status,200);
      assert.equal((await act(rows[1],'call')).status,409);
      assert.equal((await act(rows[0],'recall')).status,409,'stale revision must fail');
      rows=(await detail()).tokens;
      assert.equal((await act(rows[0],'recall')).status,200);
      rows=(await detail()).tokens;
      assert.equal((await act(rows[0],'skip')).status,200);
      rows=(await detail()).tokens;
      assert.equal((await act(rows[0],'return')).status,200);
      rows=(await detail()).tokens;
      assert.ok(rows[0].rank>rows[2].rank);
      const returnTokenPatient=rows[0].patientName===a.name?a:b;
      assert.equal((await call('/clinic-queue',returnTokenPatient.cookie)).body.active[0].ahead,2);
      assert.equal((await act(rows[1],'call')).status,200);
      rows=(await detail()).tokens;
      assert.equal((await act(rows[1],'complete')).status,200);
      rows=(await detail()).tokens;
      assert.equal((await act(rows[2],'dismiss',{reason:'Patient left clinic'})).status,200);
      rows=(await detail()).tokens;
      assert.equal((await act(rows[0],'call')).status,200);
      rows=(await detail()).tokens;
      assert.equal((await act(rows[0],'complete')).status,200);
      const closed=await call(path+'/close',doc.cookie,{requestKey:randomUUID(),expectedRevision:(await detail()).session.revision});
      assert.equal(closed.status,200);assert.equal((await detail()).session.state,'closed');
      const events=(await call(path+'/events',doc.cookie)).body.events;
      assert.equal(events[0].action,'closed');assert.ok(events.some((e:any)=>e.action==='recall'));assert.ok(events.some((e:any)=>e.action==='dismiss'&&e.reason==='Patient left clinic'));
      assert.equal((await call('/clinic-sessions',doc.cookie)).body.history[0].id,id);
      assert.equal((await call('/clinic-queue',a.cookie)).body.active.length,0);
      // Replacement code expires by authoritative clock (TTL cleanup is not the eligibility check).
      now=new Date(now.getTime()+16*60_000);
      const opened=await call('/clinic-sessions',doc.cookie,open());assert.equal(opened.status,201);
      const nextPath='/clinic-sessions/'+opened.body.sessionId;
      assert.equal((await call(nextPath+'/tokens',doc.cookie,walk(anotherA))).status,409);
      const fresh=await pass(d.cookie);
      assert.equal((await call(nextPath+'/tokens',doc.cookie,walk(fresh))).status,201);
      assert.equal((await call(nextPath,doc.cookie)).body.tokens[0].number,1);
      // Real F06/F07 booking path; check-in reserves no extra consultation seat and changes appointment revision/history.
      const plan={expectedRevision:0,published:true,reason:'Publish test hours',windows:[{day:6,start:'09:00',end:'12:00',slotMinutes:30,capacity:2}],closures:[]};
      assert.equal((await call('/schedule',doc.cookie,plan,'PATCH')).status,200);
      const slots=(await call('/availability/'+doc.id+'?date=2030-01-05')).body.slots;
      const book=async(cookie:string,slot:any)=>(await call('/appointments',cookie,{doctorId:doc.id,startAt:slot.startAt,endAt:slot.endAt,expectedFeePoisha:50000,requestKey:randomUUID()})).body.appointment;
      const apptA=await book(a.cookie,slots[0]),apptB=await book(b.cookie,slots[1]),apptC=await book(c.cookie,slots[2]);
      const appointment=(reference:string)=>({source:'appointment',reference,requestKey:randomUUID()});
      const otherOpen=await call('/clinic-sessions',other.cookie,open());
      assert.equal((await call('/clinic-sessions/'+otherOpen.body.sessionId+'/tokens',other.cookie,appointment(apptA.reference))).status,404);
      assert.equal((await call('/appointments/'+apptB.reference+'/cancel',b.cookie,{expectedRevision:1,requestKey:randomUUID()})).status,200);
      assert.equal((await call(nextPath+'/tokens',doc.cookie,appointment(apptB.reference))).status,409);
      const count=await schedules.Commitments.countDocuments();
      const checked=appointment(apptA.reference);
      assert.equal((await call(nextPath+'/tokens',doc.cookie,checked)).status,201);
      assert.equal((await call(nextPath+'/tokens',doc.cookie,checked)).status,200);
      assert.equal((await call(nextPath+'/tokens',doc.cookie,appointment(apptA.reference))).status,409);
      assert.equal(await schedules.Commitments.countDocuments(),count);
      const checkedView=(await call('/appointments/'+apptA.reference,a.cookie)).body;
      assert.ok(checkedView.appointment.queueCheckedInAt);assert.equal(checkedView.appointment.revision,2);assert.equal(checkedView.appointment.canCancel,false);assert.equal(checkedView.appointment.canReschedule,false);
      assert.equal(checkedView.events[0].action,'checked-in');
      assert.equal((await call('/appointments/'+apptA.reference+'/cancel',a.cookie,{expectedRevision:2,requestKey:randomUUID()})).status,409);
      assert.equal((await call('/appointments/'+apptA.reference+'/reschedule',a.cookie,{expectedRevision:2,requestKey:randomUUID(),startAt:slots[3].startAt,endAt:slots[3].endAt})).status,409);
      const race=await Promise.all([call(nextPath+'/tokens',doc.cookie,appointment(apptC.reference)),call('/appointments/'+apptC.reference+'/cancel',c.cookie,{expectedRevision:1,requestKey:randomUUID()})]);
      assert.ok((race[0].status===201&&race[1].status===409)||(race[0].status===409&&race[1].status===200));
      assert.equal(await queue.Tokens.countDocuments({appointmentId:(await bookings.Appointments.findOne({reference:apptC.reference}).lean())!._id}),race[0].status===201?1:0);
      // No admission on a stale prior-day session; a new pass should not be consumed.
      now=new Date('2030-01-06T02:30:00Z');const nextDay=await pass(b.cookie);
      assert.equal((await call(nextPath+'/tokens',doc.cookie,walk(nextDay))).status,409);
      assert.ok(await queue.Passes.findById(b.id).lean());
      await accounts.accounts.updateOne({_id:doc.id},{$set:{'provider.status':'suspended'}});
      assert.equal((await call(nextPath,doc.cookie)).status,403);
    } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
  } finally {await db.dropDatabase();await db.close();}
});
