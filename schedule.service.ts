import { z } from 'zod';
import type { ScheduleData, Window } from './schedule.model';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(s => { const d = new Date(s + 'T00:00:00Z'); return !isNaN(+d) && d.toISOString().startsWith(s); }, 'Invalid date');
const shape = {
  start: z.number().int().min(0).max(1439), end: z.number().int().min(1).max(1440),
  slotMinutes: z.number().int().min(5).max(240), capacity: z.number().int().min(1).max(100),
};
const fits = (w: Window) => w.end - w.start >= w.slotMinutes;
const msg = 'End time must be at least one slot after start time';
const window = z.object(shape).refine(fits, msg);

export const scheduleInput = z.object({
  version: z.number().int().min(0),
  acknowledgeConflicts: z.boolean().default(false),
  weekly: z.array(z.object({ day: z.number().int().min(0).max(6), ...shape }).refine(fits, msg)).max(50),
  exceptions: z.array(z.object({ date, windows: z.array(window).max(10) })).max(100),
  closures: z.array(z.object({ from: date, to: date, reason: z.string().trim().min(1).max(200) })
    .refine(c => c.from <= c.to, 'Closure ends before it starts')).max(50),
});

const overlaps = (list: Window[]) =>
  [...list].sort((a, b) => a.start - b.start).some((w, i, s) => i > 0 && w.start < s[i - 1].end);
const weekday = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay();

export function windowsOn(s: ScheduleData, d: string): Window[] {
  if (s.closures.some(c => d >= c.from && d <= c.to)) return [];
  const ex = s.exceptions.find(e => e.date === d);
  return ex ? ex.windows : s.weekly.filter(w => w.day === weekday(d));
}

/** `all` = every schedule of ONE doctor (all practices), including the proposed one. */
export function findOverlap(all: ScheduleData[]): string | null {
  for (const s of all) {
    if (new Set(s.exceptions.map(e => e.date)).size !== s.exceptions.length) return 'Only one exception is allowed per date';
  }
  for (let day = 0; day < 7; day++) {
    if (overlaps(all.flatMap(s => s.weekly.filter(w => w.day === day)))) return `Weekly hours overlap (day ${day})`;
  }
  for (const d of new Set(all.flatMap(s => s.exceptions.map(e => e.date)))) {
    if (overlaps(all.flatMap(s => windowsOn(s, d)))) return `Hours overlap on ${d}`;
  }
  return null;
}

const DHAKA = 6 * 3600_000; // UTC+6, no daylight saving
export const dhakaNow = () => {
  const d = new Date(Date.now() + DHAKA);
  return { date: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
};

export function deriveSlots(s: ScheduleData, days: number) {
  const now = dhakaNow();
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.parse(now.date) + i * 86400_000).toISOString().slice(0, 10);
    const slots = windowsOn(s, d).flatMap(w => {
      const out: { start: number; end: number; capacity: number }[] = [];
      for (let t = w.start; t + w.slotMinutes <= w.end; t += w.slotMinutes) {
        if (i > 0 || t > now.minute) out.push({ start: t, end: t + w.slotMinutes, capacity: w.capacity });
      }
      return out;
    }).sort((a, b) => a.start - b.start);
    return { date: d, slots };
  }).filter(x => x.slots.length);
}

/* The booking feature plugs in here later. Until then there are no appointments. */
export interface Appointment { id: string; date: string; start: number; end: number }
export type AppointmentProvider = (doctorId: string, practiceId: string, fromDate: string) => Promise<Appointment[]>;
let provider: AppointmentProvider = async () => [];
export const setAppointmentProvider = (p: AppointmentProvider) => { provider = p; };
export const confirmedAppointments: AppointmentProvider = (...a) => provider(...a);

export const stillCovered = (s: ScheduleData, a: Appointment) =>
  windowsOn(s, a.date).some(w => a.start >= w.start && a.end <= w.end &&
    (a.start - w.start) % w.slotMinutes === 0 && a.end - a.start === w.slotMinutes);
