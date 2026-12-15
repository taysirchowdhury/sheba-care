export interface Place {
  formatted: string;
  lat: number;
  lng: number;
  precision: string;
}

const TOO_BROAD = ["country", "state", "county", "city", "postcode", "unknown"];

export class GeocodeError extends Error {
  constructor(message: string, public status = 422) {
    super(message);
  }
}

export async function geocode(text: string, precise: boolean): Promise<Place[]> {
  const apiKey = process.env.GEOAPIFY_KEY;
  if (!apiKey) {
    throw new GeocodeError("Location service is not configured.", 500);
  }

  const q = new URLSearchParams({
    text,
    filter: "countrycode:bd",
    format: "json",
    limit: "5",
    apiKey,
  });

  const res = await fetch(`https://api.geoapify.com/v1/geocode/search?${q}`, {
    signal: AbortSignal.timeout(8000),
  }).catch(() => {
    throw new GeocodeError("The location service did not respond. Try again.", 502);
  });

  if (!res.ok) {
    throw new GeocodeError("The location service rejected the request. Try again later.", 502);
  }

  const data = (await res.json()) as { results?: any[] };
  const places = (data.results ?? [])
    .filter(
      r =>
        typeof r.lat === "number" &&
        typeof r.lon === "number" &&
        (!precise || (!TOO_BROAD.includes(r.result_type) && (r.rank?.confidence ?? 0) >= 0.3))
    )
    .map(r => ({
      formatted: String(r.formatted ?? text),
      lat: r.lat,
      lng: r.lon,
      precision: String(r.result_type ?? "unknown"),
    }));

  if (!places.length) {
    throw new GeocodeError("No matching location found. Add a house, road or landmark and try again.");
  }

  return places;
}