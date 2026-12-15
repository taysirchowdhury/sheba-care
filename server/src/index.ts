import "dotenv/config";
import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import mongoose from "mongoose";
import { practiceRoutes } from "./routes";
import { Practice } from "./model";

const REQUIRED_ENV = ["MONGODB_URI", "JWT_SECRET", "GEOAPIFY_KEY"] as const;
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const origin = process.env.CLIENT_URL ?? "http://localhost:5173";
const port = Number(process.env.PORT ?? 4000);

const app = express();
app.set("trust proxy", 1);
app.use(cors({ origin }), express.json({ limit: "20kb" }));

const http = createServer(app);
const io = new Server(http, { cors: { origin } });
io.on("connection", s => s.join("discovery")); // server-only, public "refresh" signal

app.use("/api", practiceRoutes(io));

async function start() {
  try {
    await mongoose.connect(process.env.MONGODB_URI!);
    await Practice.init();
    http.listen(port, () => console.log(`API ready on port ${port}`));
  } catch (err) {
    console.error("Failed to start server:", err);
    process.exit(1);
  }
}

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down gracefully...`);
  io.close();
  http.close(async () => {
    await mongoose.disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start();