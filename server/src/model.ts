import { Schema, model } from "mongoose";

const schema = new Schema(
  {
    doctorId: { type: String, required: true, unique: true },
    doctorName: { type: String, required: true, trim: true, maxlength: 120 },
    specialty: { type: String, required: true, trim: true, maxlength: 100 },
    clinicName: { type: String, required: true, trim: true, maxlength: 150 },
    area: { type: String, required: true, trim: true, maxlength: 100 },
    address: { type: String, required: true, trim: true, maxlength: 200 },
    formattedAddress: { type: String, required: true, maxlength: 250 },
    location: {
      type: { type: String, enum: ["Point"], required: true },
      coordinates: { type: [Number], required: true }, // [longitude, latitude]
    },
    fee: { type: Number, required: true, min: 0, max: 100000 },
    publicPhone: { type: String, default: "", trim: true, maxlength: 25 },
    isVerified: { type: Boolean, default: false }, // only an admin changes this
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

schema.index({ location: "2dsphere" });
schema.index({ isVerified: 1, isActive: 1, specialty: 1, area: 1 });

export const Practice = model("DoctorPractice", schema);