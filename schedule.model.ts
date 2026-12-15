import { Schema, model, Types } from 'mongoose';

export interface Window { start: number; end: number; slotMinutes: number; capacity: number } // minutes from 00:00, Asia/Dhaka
export interface Weekly extends Window { day: number }              // 0 = Sunday
export interface Exception { date: string; windows: Window[] }      // empty windows = closed that day
export interface Closure { from: string; to: string; reason: string } // inclusive YYYY-MM-DD
export interface ScheduleData { weekly: Weekly[]; exceptions: Exception[]; closures: Closure[] }

const win = { start: Number, end: Number, slotMinutes: Number, capacity: Number };
const scheduleSchema = new Schema({
  doctorId: { type: Types.ObjectId, required: true, index: true },
  practiceId: { type: Types.ObjectId, required: true },
  weekly: [{ _id: false, day: Number, ...win }],
  exceptions: [{ _id: false, date: String, windows: [{ _id: false, ...win }] }],
  closures: [{ _id: false, from: String, to: String, reason: String }],
  version: { type: Number, default: 0 },
}, { timestamps: true });
scheduleSchema.index({ doctorId: 1, practiceId: 1 }, { unique: true });

export const Schedule = model('Schedule', scheduleSchema);
export const ScheduleHistory = model('ScheduleHistory', new Schema({
  doctorId: Types.ObjectId, practiceId: Types.ObjectId, changedBy: Types.ObjectId,
  version: Number, before: Schema.Types.Mixed, after: Schema.Types.Mixed,
  affectedAppointmentIds: [String],
}, { timestamps: true }));
// One document per doctor; writing it inside a transaction serialises concurrent saves.
export const ScheduleLock = model('ScheduleLock', new Schema({ _id: String, n: Number }));
