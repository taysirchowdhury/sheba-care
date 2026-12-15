import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export type Role = "patient" | "doctor" | "pharmacy" | "admin";

export interface AuthUser {
  sub: string;
  role: Role;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

// Replace with your team's auth middleware if one exists.
export const requireRole =
  (role: Role) => (req: AuthRequest, res: Response, next: NextFunction) => {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      return res.status(500).json({ message: "Server configuration error." });
    }

    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

    if (!token) {
      return res.status(401).json({ message: "Sign in to continue." });
    }

    try {
      const payload = jwt.verify(token, secret, { algorithms: ["HS256"] }) as AuthUser;
      if (!payload?.sub || !payload?.role) {
        return res.status(401).json({ message: "Invalid session. Sign in again." });
      }
      req.user = payload;
    } catch {
      return res.status(401).json({ message: "Sign in to continue." });
    }

    if (req.user.role !== role) {
      return res.status(403).json({ message: "You do not have access." });
    }

    next();
  };