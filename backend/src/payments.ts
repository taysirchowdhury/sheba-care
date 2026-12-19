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
