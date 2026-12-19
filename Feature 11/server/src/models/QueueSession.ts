import { Schema, model, Types } from 'mongoose';

export type SessionStatus = 'open' | 'closed';

export interface IQueueSession {
  doctorId: Types.ObjectId;
  practiceId?: Types.ObjectId;
  /** Clinic-local calendar day (Asia/Dhaka), YYYY-MM-DD. */
  clinicDate: string;
  title?: string;
  status: SessionStatus;
  /** Highest token issued so far; incremented atomically. */
  lastTokenNumber: number;
  /** Monotonically incremented on every state change (serializes transactions and orders snapshots). */
  version: number;
  /** Used only for the approximate wait estimate. */
  avgConsultMinutes: number;
  openedBy: Types.ObjectId;
  openedAt: Date;
  closedBy?: Types.ObjectId;
  closedAt?: Date;
}

const queueSessionSchema = new Schema<IQueueSession>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true, index: true },
    practiceId: { type: Schema.Types.ObjectId },
    clinicDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    title: { type: String, trim: true, maxlength: 120 },
    status: { type: String, enum: ['open', 'closed'], default: 'open', required: true },
    lastTokenNumber: { type: Number, default: 0, min: 0 },
    version: { type: Number, default: 0, min: 0 },
    avgConsultMinutes: { type: Number, default: 10, min: 1, max: 120 },
    openedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    openedAt: { type: Date, default: () => new Date() },
    closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    closedAt: { type: Date },
  },
  { timestamps: true },
);

// A doctor can have only one open session per practice at a time.
queueSessionSchema.index(
  { doctorId: 1, practiceId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'open' } },
);
queueSessionSchema.index({ doctorId: 1, clinicDate: -1, openedAt: -1 });

export const QueueSession = model<IQueueSession>('QueueSession', queueSessionSchema);
