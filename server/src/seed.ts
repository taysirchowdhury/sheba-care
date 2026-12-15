import "dotenv/config";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { geocode } from "./geoapify";
import { Practice } from "./model";

if (!process.env.MONGODB_URI || !process.env.JWT_SECRET || !process.env.GEOAPIFY_KEY) {
  console.error("Missing MONGODB_URI, JWT_SECRET, or GEOAPIFY_KEY in environment.");
  process.exit(1);
}

const demo = [
  ["demo-1", "Dr. Demo Rahman", "Cardiology", "Demo Heart Clinic", "Dhanmondi", "Road 27, Dhanmondi, Dhaka", 1000],
  ["demo-2", "Dr. Demo Sultana", "Dermatology", "Demo Skin Care", "Gulshan", "Gulshan Avenue, Dhaka", 1200],
  ["demo-3", "Dr. Demo Karim", "Pediatrics", "Demo Child Clinic", "Mirpur", "Mirpur 10, Dhaka", 700],
] as const;

(async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI!);
    await Practice.init();

    for (const [doctorId, doctorName, specialty, clinicName, area, address, fee] of demo) {
      try {
        const [p] = await geocode(address, true);
        await Practice.updateOne(
          { doctorId },
          {
            doctorName,
            specialty,
            clinicName,
            area,
            address,
            fee,
            isVerified: true,
            isActive: true,
            formattedAddress: p.formatted,
            location: { type: "Point", coordinates: [p.lng, p.lat] },
          },
          { upsert: true }
        );
        console.log("Seeded", doctorName, "->", p.formatted);
      } catch (e) {
        console.warn("Skipped", doctorName, (e as Error).message);
      }
    }

    for (const role of ["doctor", "admin"]) {
      console.log(
        role,
        "token:",
        jwt.sign({ sub: `demo-${role}`, role }, process.env.JWT_SECRET!, {
          expiresIn: "1d",
          algorithm: "HS256",
        })
      );
    }
  } finally {
    await mongoose.disconnect();
  }
})();