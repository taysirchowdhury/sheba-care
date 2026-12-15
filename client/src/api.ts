export const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

export interface Practice {
  _id: string; doctorName: string; specialty: string; clinicName: string; area: string;
  formattedAddress: string; fee: number; publicPhone?: string; distance?: number;
  location: { coordinates: [number, number] };
}
export interface Place { formatted: string; lat: number; lng: number; precision: string; token?: string }

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem("token");
  const res = await fetch(`${BASE}/api${path}`, {
    ...init, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message ?? "Request failed. Try again.");
  return data as T;
}
