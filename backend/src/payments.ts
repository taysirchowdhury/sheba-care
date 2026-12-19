import { Schema, type Connection } from 'mongoose';
import type { paymentMethods } from './fulfillment-rules.ts';

// Shared payment-record interface for pickup orders. F10 records real counter payments taken at handover.
// F09 adds clearly marked shurjoPay Sandbox test records to the same collection.

export interface PaymentRecord {
  orderReference: string;
  pharmacyId: string;
  accountId: string;
  kind: 'counter';
  amountPoisha: number;
  currency: 'BDT';
  method: typeof paymentMethods[number];
  receiptNumber?: string;
  recordedBy: string;
  recordedAt: Date;
}

const paymentSchema = new Schema<PaymentRecord>({
  orderReference: { type: String, required: true },
  pharmacyId: { type: String, required: true },
  accountId: { type: String, required: true },
  kind: { type: String, required: true },
  amountPoisha: { type: Number, required: true },
  currency: { type: String, required: true },
  method: String,
  receiptNumber: String,
  recordedBy: { type: String, required: true },
  recordedAt: { type: Date, required: true },
}, { versionKey: false });
// One counter payment per order; test attempts added by F09 are not limited by this index.
paymentSchema.index({ orderReference: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: 'counter' } });
paymentSchema.index({ pharmacyId: 1, recordedAt: -1 });

export async function createPaymentStore(db: Connection) {
  const Payments = db.model('PickupPayment', paymentSchema, 'pickup_payments');
  await Payments.createCollection();
  await Payments.createIndexes();
  return Payments;
}

// F09: shurjoPay Sandbox test-payment attempts. environment is always 'sandbox': no real money moves.
// The patient's phone number is sent to the sandbox for the attempt and deliberately not stored here.
export type SandboxAttemptStatus = 'started' | 'initiated' | 'verified' | 'failed' | 'cancelled' | 'unverified' | 'error';
export interface SandboxAttempt {
  customerOrderId: string; // the order id we send to shurjoPay, unique per attempt
  orderReference: string;
  pharmacyId: string;
  accountId: string;
  environment: 'sandbox';
  amountPoisha: number;
  currency: 'BDT';
  status: SandboxAttemptStatus;
  active?: boolean;
  checkoutUrl?: string;
  appliedToOrder?: boolean;
  spOrderId?: string; // shurjoPay's payment id
  spCode?: string;
  bankTrxId?: string;
  createdAt: Date;
  updatedAt: Date;
  verifiedAt?: Date;
}
const sandboxAttemptSchema = new Schema<SandboxAttempt>({
  customerOrderId: { type: String, required: true, unique: true },
  orderReference: { type: String, required: true },
  pharmacyId: { type: String, required: true },
  accountId: { type: String, required: true },
  environment: { type: String, required: true, enum: ['sandbox'] },
  amountPoisha: { type: Number, required: true },
  currency: { type: String, required: true },
  status: { type: String, required: true },
  active: Boolean,
  checkoutUrl: String,
  appliedToOrder: Boolean,
  spOrderId: String,
  spCode: String,
  bankTrxId: String,
  createdAt: { type: Date, required: true },
  updatedAt: { type: Date, required: true },
  verifiedAt: Date,
}, { versionKey: false });
sandboxAttemptSchema.index({ spOrderId: 1 }, { unique: true, partialFilterExpression: { spOrderId: { $type: 'string' } } });
sandboxAttemptSchema.index({ orderReference: 1, createdAt: -1 });
sandboxAttemptSchema.index({ orderReference: 1, active: 1 }, { unique: true, partialFilterExpression: { active: true } });

export async function createSandboxAttemptStore(db: Connection) {
  const Attempts = db.model('PickupSandboxPayment', sandboxAttemptSchema, 'pickup_sandbox_payments');
  await Attempts.createCollection();
  await Attempts.createIndexes();
  return Attempts;
}
