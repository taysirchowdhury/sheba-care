import { Schema } from 'mongoose';

export interface DoctorPractice {
  clinic: string;
  specialty: string;
  area: string;
  address: string;
  feePoisha: number;
  active: boolean;
  revision: number;
  location: { type: 'Point'; coordinates: [number, number] };
  confirmedAddress: string;
  matchKind: string;
  updatedAt: Date;
}

const pointSchema = new Schema<DoctorPractice['location']>({
  type: { type: String, enum: ['Point'], required: true },
  coordinates: { type: [Number], required: true },
}, { _id: false });

export const doctorPracticeSchema = new Schema<DoctorPractice>({
  clinic: { type: String, required: true },
  specialty: { type: String, required: true },
  area: { type: String, required: true },
  address: { type: String, required: true },
  feePoisha: { type: Number, required: true },
  active: { type: Boolean, required: true },
  revision: { type: Number, required: true },
  location: { type: pointSchema, required: true },
  confirmedAddress: { type: String, required: true },
  matchKind: { type: String, required: true },
  updatedAt: { type: Date, required: true },
}, { _id: false });

