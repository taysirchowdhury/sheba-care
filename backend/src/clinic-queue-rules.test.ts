import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { admitInput, codeDigest, isActiveToken, newCheckinCode, queueAhead, tokenInput, transitionQueue } from './clinic-queue-rules.ts';

test('clinic queue validates state transitions and keeps skipped tokens active until resolved', () => {
  assert.equal(transitionQueue('waiting','call'),'called');
  assert.equal(transitionQueue('called','recall'),'called');
  assert.equal(transitionQueue('called','skip'),'skipped');
  assert.equal(transitionQueue('skipped','return'),'waiting');
  assert.equal(transitionQueue('called','complete'),'completed');
  assert.equal(transitionQueue('waiting','dismiss'),'dismissed');
  assert.equal(transitionQueue('skipped','dismiss'),'dismissed');
  for(const state of ['completed','dismissed'] as const) {
    assert.equal(isActiveToken(state),false);
    for(const action of ['call','recall','skip','return','complete','dismiss'] as const) assert.equal(transitionQueue(state,action),null);
  }
  assert.equal(transitionQueue('waiting','complete'),null);
  assert.equal(transitionQueue('skipped','call'),null);
  assert.equal(transitionQueue('called','dismiss'),null);
  assert.equal(isActiveToken('skipped'),true);
});
test('approximate position counts the called consultation and earlier waiting ranks only', () => {
  const queue=[{state:'called' as const,rank:1},{state:'skipped' as const,rank:2},{state:'waiting' as const,rank:3},{state:'waiting' as const,rank:5},{state:'completed' as const,rank:0}];
  assert.equal(queueAhead(queue[3],queue),2);
  assert.equal(queueAhead(queue[0],queue),0);
  assert.equal(queueAhead(queue[1],queue),null);
  assert.equal(queueAhead(queue[4],queue),null);
});
test('private check-in codes are random, normalized and hashed; forged IDs and status are rejected', () => {
  const code=newCheckinCode(),requestKey=randomUUID();
  assert.match(code,/^[0-9A-F]{24}$/);
  assert.notEqual(code,newCheckinCode());
  assert.match(codeDigest(code),/^[a-f0-9]{64}$/);
  assert.equal((admitInput.parse({source:'walk-in',code:code.toLowerCase().match(/.{1,4}/g)!.join(' '),requestKey}) as {code:string}).code,code);
  assert.equal(admitInput.safeParse({source:'walk-in',code:'secret',requestKey}).success,false);
  assert.equal(admitInput.safeParse({source:'walk-in',code,requestKey,patientId:'forged'}).success,false);
  assert.equal(admitInput.safeParse({source:'appointment',reference:'SC-A-0123456789ABCDEF',requestKey,doctorId:'forged'}).success,false);
  assert.equal(tokenInput.safeParse({action:'dismiss',expectedRevision:1,requestKey}).success,false);
  assert.equal(tokenInput.safeParse({action:'dismiss',expectedRevision:1,requestKey,reason:'Patient left'}).success,true);
  assert.equal(tokenInput.safeParse({action:'call',expectedRevision:1,requestKey,state:'completed'}).success,false);
});
