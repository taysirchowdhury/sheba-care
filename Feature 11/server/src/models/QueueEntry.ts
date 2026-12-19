import { Schema, model, Types } from 'mongoose';

export const ENTRY_STATUSES = ['waiting', 'called', 'skipped', 'completed', 'cancelled'] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];
export type EntrySource = 'walk-in' | 'appointment';

export interface IEntryHistory {
  status: EntryStatus;
  at: Date;
  by?: Types.ObjectId;
  note?: string;
}

export interface IQueueEntry {
  sessionId: Types.ObjectId;
  tokenNumber: number;
  source: EntrySource;
  status: EntryStatus;
  /** true while waiting/called/skipped; false once completed/cancelled. Drives the partial unique indexes. */
  isActive: boolean;
  displayName: string;
  phone?: string;
  /** Registered patient account (always set for appointment check-ins, optional for walk-ins). */
  patientId?: Types.ObjectId;
  /** Only set for appointment check-ins. Walk-ins never need F07. */
  appointmentId?: Types.ObjectId;
  bookingReference?: string;
  /** Walk-ins without an account: phone|name, used to block accidental double registration. */
  dedupeKey?: string;
  registeredBy: Types.ObjectId;
  checkedInAt: Date;
  calledAt?: Date;
  lastRecalledAt?: Date;
  recallCount: number;
  skippedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
  cancelReason?: string;
  history: IEntryHistory[];
}

const historySchema = new Schema<IEntryHistory>(
  {
    status: { type: String, enum: ENTRY_STATUSES, required: true },
    at: { type: Date, required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    note: { type: String },
  },
  { _id: false },
);

const queueEntrySchema = new Schema<IQueueEntry>(
  {
    sessionId: { type: Schema.Types.ObjectId, ref: 'QueueSession', required: true },
    tokenNumber: { type: Number, required: true, min: 1 },
    source: { type: String, enum: ['walk-in', 'appointment'], required: true },
    status: { type: String, enum: ENTRY_STATUSES, default: 'waiting', required: true },
    isActive: { type: Boolean, default: true, required: true },
    displayName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String },
    patientId: { type: Schema.Types.ObjectId, ref: 'User' },
    appointmentId: { type: Schema.Types.ObjectId },
    bookingReference: { type: String },
    dedupeKey: { type: String },
    registeredBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    checkedInAt: { type: Date, default: () => new Date() },
    calledAt: Date,
    lastRecalledAt: Date,
    recallCount: { type: Number, default: 0 },
    skippedAt: Date,
    completedAt: Date,
    cancelledAt: Date,
    cancelReason: String,
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

// Tokens are unique and sequential within a session.
queueEntrySchema.index({ sessionId: 1, tokenNumber: 1 }, { unique: true });

// Duplicate ACTIVE check-ins are rejected by the database, even under races.
// Using $type avoids indexing explicit null values.
queueEntrySchema.index(
  { sessionId: 1, patientId: 1 },
  { unique: true, partialFilterExpression: { isActive: true, patientId: { $type: 'objectId' } } },
);
queueEntrySchema.index(
  { sessionId: 1, appointmentId: 1 },
  { unique: true, partialFilterExpression: { isActive: true, appointmentId: { $type: 'objectId' } } },
);
queueEntrySchema.index(
  { sessionId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { isActive: true, dedupeKey: { $type: 'string' } } },
);

// Prevent the same appointment from being completed more than once across sessions.
queueEntrySchema.index(
  { appointmentId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'completed', appointmentId: { $type: 'objectId' } } },
);

// At most one token can be "called" (in consultation) per session.
queueEntrySchema.index(
  { sessionId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'called' } },
);

queueEntrySchema.index({ sessionId: 1, status: 1, tokenNumber: 1 });
queueEntrySchema.index({ patientId: 1, isActive: 1, checkedInAt: -1 });

export const QueueEntry = model<IQueueEntry>('QueueEntry', queueEntrySchema);
