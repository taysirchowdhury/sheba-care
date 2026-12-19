import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { appointmentReference } from './appointment-rules.ts';

export const queueId = z.uuid();
const requestKey = z.uuid();
const expectedRevision = z.number().int().min(1);
const reason = z.string().trim().min(3).max(200).refine(text => !/[\p{Cc}\p{Cf}]/u.test(text));
export const maxSessionTokens = 500;
export const passLifetimeMs = 15 * 60 * 1000;
export const sessionOpenInput = z.strictObject({ requestKey });
export const sessionCloseInput = z.strictObject({ requestKey, expectedRevision });
export const checkinCode = z.string().max(40).transform(text => text.replace(/[ -]/g, '').toUpperCase()).pipe(z.string().regex(/^[0-9A-F]{24}$/));
export const admitInput = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('walk-in'), code: checkinCode, requestKey }),
  z.strictObject({ source: z.literal('appointment'), reference: appointmentReference, requestKey }),
]);
export const queueActions = ['call', 'recall', 'skip', 'return', 'complete', 'dismiss'] as const;
export const tokenInput = z.strictObject({ action: z.enum(queueActions), expectedRevision, requestKey, reason: reason.optional() })
  .refine(input => input.action === 'dismiss' ? Boolean(input.reason) : input.reason === undefined, { message: 'A reason is required only for dismissal.' });
export const pageInput = z.strictObject({ page: z.coerce.number().int().min(1).max(1000).default(1) });
export type QueueAction = typeof queueActions[number];
export type QueueState = 'waiting' | 'called' | 'skipped' | 'completed' | 'dismissed';
export function transitionQueue(state: QueueState, action: QueueAction): QueueState | null {
  if (state === 'waiting') return action === 'call' ? 'called' : action === 'dismiss' ? 'dismissed' : null;
  if (state === 'called') return action === 'recall' ? 'called' : action === 'skip' ? 'skipped' : action === 'complete' ? 'completed' : null;
  if (state === 'skipped') return action === 'return' ? 'waiting' : action === 'dismiss' ? 'dismissed' : null;
  return null;
}
export const isActiveToken = (state: QueueState) => state === 'waiting' || state === 'called' || state === 'skipped';
export const newCheckinCode = () => randomBytes(12).toString('hex').toUpperCase();
export const codeDigest = (code: string) => createHash('sha256').update(code).digest('hex');
export function queueAhead(token: { state: QueueState; rank: number }, queue: { state: QueueState; rank: number }[]) {
  if (token.state === 'called') return 0;
  if (token.state !== 'waiting') return null;
  return queue.filter(row => row.state === 'called' || (row.state === 'waiting' && row.rank < token.rank)).length;
}
