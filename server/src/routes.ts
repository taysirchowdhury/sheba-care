import { Router, type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import type { Server } from "socket.io";
import { requireRole, type AuthRequest } from "./auth";
import { geocode, GeocodeError } from "./geoapify";
import { Practice } from "./model";

const wrap =
  (fn: (req: AuthRequest, res: any) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req as AuthRequest, res).catch(next);
  };

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const rawStr = (v: unknown) => (typeof v === "string" ? v : "");

const PHONE_REGEX = /^[+\d\s()-]{0,25}$/;
const MAX_FEE = 100_000;

const PUBLIC = {
  doctorName: 1,
  specialty: 1,
  clinicName: 1,
  area: 1,
  formattedAddress: 1,
  location: 1,
  fee: 1,
  publicPhone: 1,
  distance: 1,
} as const;

interface GeocodeTokenPayload {
  formatted: string;
  lat: number;
  lng: number;
  precision: string;
  address: string;
  area: string;
  doctor: string;
}

export function practiceRoutes(io: Server) {
  const r = Router();
  const limit = rateLimit({ windowMs: 60_000, limit: 20 });
  const changed = () => io.to("discovery").emit("practices:changed");

  r.get(
    "/practices",
    wrap(async (req, res) => {
      const filter: Record<string, unknown> = { isVerified: true, isActive: true };
      const specialty = str(req.query.specialty, 100);
      const area = str(req.query.area, 100);
      if (specialty) filter.specialty = specialty;
      if (area) filter.area = area;

      const hasLat = req.query.lat !== undefined && str(req.query.lat) !== "";
      const hasLng = req.query.lng !== undefined && str(req.query.lng) !== "";
      const lat = hasLat ? Number(str(req.query.lat)) : NaN;
      const lng = hasLng ? Number(str(req.query.lng)) : NaN;
      const km = Math.min(Math.max(Number(req.query.km) || 5, 1), 50);

      if (hasLat || hasLng) {
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          return res.status(400).json({ message: "Invalid location." });
        }

        const results = await Practice.aggregate([
          {
            $geoNear: {
              near: { type: "Point", coordinates: [lng, lat] },
              distanceField: "distance",
              maxDistance: km * 1000,
              query: filter,
              spherical: true,
            },
          },
          { $limit: 50 },
          { $project: PUBLIC },
        ]);
        return res.json(results);
      }

      const results = await Practice.find(filter, PUBLIC).sort({ doctorName: 1 }).limit(50).lean();
      res.json(results);
    })
  );

  r.get(
    "/practices/filters",
    wrap(async (_req, res) => {
      const q = { isVerified: true, isActive: true };
      const [specialties, areas] = await Promise.all([
        Practice.distinct("specialty", q),
        Practice.distinct("area", q),
      ]);
      res.json({
        specialties: specialties.filter(Boolean).sort((a, b) => a.localeCompare(b)),
        areas: areas.filter(Boolean).sort((a, b) => a.localeCompare(b)),
      });
    })
  );

  r.get(
    "/places",
    limit,
    wrap(async (req, res) => {
      const text = str(req.query.text);
      if (text.length < 3) {
        return res.status(400).json({ message: "Type at least 3 characters." });
      }
      res.json(await geocode(text, false));
    })
  );

  r.get(
    "/practices/mine",
    requireRole("doctor"),
    wrap(async (req, res) => {
      const mine = await Practice.findOne({ doctorId: req.user!.sub }).lean();
      res.json(mine);
    })
  );

  // Step 1: geocode. Each candidate is signed so the browser cannot alter coordinates.
  r.post(
    "/practices/geocode",
    requireRole("doctor"),
    limit,
    wrap(async (req, res) => {
      const address = str(req.body.address, 200);
      const area = str(req.body.area, 100);
      if (!address || !area) {
        return res.status(400).json({ message: "Enter the address and practice area." });
      }

      const places = await geocode(`${address}, ${area}, Bangladesh`, true);
      res.json(
        places.map(p => ({
          ...p,
          token: jwt.sign(
            { ...p, address, area, doctor: req.user!.sub } satisfies GeocodeTokenPayload,
            process.env.JWT_SECRET!,
            { expiresIn: "10m", algorithm: "HS256" }
          ),
        }))
      );
    })
  );

  // Step 2: save either a newly confirmed location (resets verification) or profile-only edits on an existing practice.
  r.put(
    "/practices/mine",
    requireRole("doctor"),
    wrap(async (req, res) => {
      const fee = Number(req.body.fee);
      if (req.body.fee === "" || !Number.isFinite(fee) || fee < 0 || fee > MAX_FEE) {
        return res.status(400).json({ message: `Enter a valid fee between 0 and ${MAX_FEE}.` });
      }

      const doctorName = str(req.body.doctorName, 120);
      const specialty = str(req.body.specialty, 100);
      const clinicName = str(req.body.clinicName, 150);
      const publicPhone = str(req.body.publicPhone, 25);

      if (!doctorName || !specialty || !clinicName) {
        return res.status(400).json({ message: "Name, specialty and clinic are required." });
      }
      if (publicPhone && !PHONE_REGEX.test(publicPhone)) {
        return res.status(400).json({ message: "Enter a valid phone number." });
      }

      const token = rawStr(req.body.token).trim();

      // Case A: Profile-only update without changing clinic location
      if (!token) {
        const existing = await Practice.findOneAndUpdate(
          { doctorId: req.user!.sub },
          { doctorName, specialty, clinicName, publicPhone, fee },
          { new: true, runValidators: true }
        );
        if (!existing) {
          return res.status(400).json({ message: "Confirm your clinic location before saving." });
        }
        changed();
        return res.json(existing);
      }

      // Case B: New practice or relocated clinic — verify signed geocode token and require admin re-verification
      let p: GeocodeTokenPayload;
      try {
        p = jwt.verify(token, process.env.JWT_SECRET!, {
          algorithms: ["HS256"],
        }) as GeocodeTokenPayload;
      } catch {
        return res.status(400).json({ message: "Confirm the location again before saving." });
      }

      if (p.doctor !== req.user!.sub) {
        return res.status(403).json({ message: "This location is not yours." });
      }

      const saved = await Practice.findOneAndUpdate(
        { doctorId: req.user!.sub },
        {
          doctorName,
          specialty,
          clinicName,
          publicPhone,
          fee,
          address: p.address,
          area: p.area,
          formattedAddress: p.formatted,
          location: { type: "Point", coordinates: [p.lng, p.lat] },
          isVerified: false, // Reset verification whenever a new or changed location is saved
        },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      );

      changed();
      res.json(saved);
    })
  );

  r.patch(
    "/practices/:id/status",
    requireRole("admin"),
    wrap(async (req, res) => {
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ message: "Invalid practice ID." });
      }

      const update: Record<string, boolean> = {};
      for (const k of ["isVerified", "isActive"]) {
        if (typeof req.body[k] === "boolean") update[k] = req.body[k];
      }

      if (!Object.keys(update).length) {
        return res.status(400).json({ message: "No valid status fields provided." });
      }

      const doc = await Practice.findByIdAndUpdate(req.params.id, update, { new: true });
      if (!doc) {
        return res.status(404).json({ message: "Practice not found." });
      }

      changed();
      res.json(doc);
    })
  );

  r.use((err: Error, _req: any, res: any, _next: any) => {
    if (err instanceof GeocodeError) {
      return res.status(err.status).json({ message: err.message });
    }
    console.error(err);
    res.status(500).json({ message: "Something went wrong. Try again." });
  });

  return r;
}