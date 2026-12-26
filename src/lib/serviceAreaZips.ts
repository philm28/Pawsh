// ZIP-code fallback for the service-area check.
//
// Used only when the Google-backed lookup (address-autocomplete / check-service-area)
// is unavailable, so people can still type their address and continue.
//
// The real check measures drive time from the home base (4779 Newcastle Dr, Frisco, TX 75034):
//   <= 30 min  -> in_area
//   31-45 min  -> extended_area (+$10 flat fee per visit)
//   > 45 min   -> too_far
// ZIP codes are only an approximation of drive time, so these lists are deliberately
// conservative and should be reviewed by Emma.
//   listed in-area ZIP            -> in_area
//   listed extended-area ZIP      -> extended_area (+$10)
//   other DFW-area ZIP (75/76xxx) -> "unknown": allowed to sign up, Emma confirms the area by hand
//   ZIP outside 75xxx/76xxx       -> too_far: waitlist

export type ZipAreaStatus = "in_area" | "extended_area" | "too_far" | "unknown";

// Frisco and the immediately surrounding communities (normally within ~30 min).
export const IN_AREA_ZIPS: Record<string, string> = {
  "75033": "Frisco",
  "75034": "Frisco",
  "75035": "Frisco",
  "75036": "Frisco",
  "75078": "Prosper",
  "75068": "Little Elm",
  "75056": "The Colony",
  "75009": "Celina",
  "75013": "Allen",
  "75002": "Allen",
  "75069": "McKinney",
  "75070": "McKinney",
  "75071": "McKinney",
  "75072": "McKinney",
  "75024": "Plano",
  "75025": "Plano",
  "75093": "Plano",
  "75023": "Plano",
  "75074": "Plano",
  "75075": "Plano",
};

// Next ring out (normally ~30-45 min): offered with the out-of-area fee, same as today.
export const EXTENDED_AREA_ZIPS: Record<string, string> = {
  "75094": "Murphy",
  "75098": "Wylie",
  "75048": "Sachse",
  "75082": "Richardson",
  "75080": "Richardson",
  "75081": "Richardson",
  "75252": "Dallas",
  "75248": "Dallas",
  "75287": "Dallas",
  "75001": "Addison",
  "75006": "Carrollton",
  "75007": "Carrollton",
  "75010": "Carrollton",
  "75067": "Lewisville",
  "75077": "Lewisville",
  "75019": "Coppell",
  "75022": "Flower Mound",
  "75028": "Flower Mound",
  "75454": "Melissa",
  "75407": "Princeton",
  "76227": "Aubrey",
};

export function normalizeZip(zip: string): string | null {
  const m = zip.trim().match(/^(\d{5})(?:-\d{4})?$/);
  return m ? m[1] : null;
}

/** Pull a 5-digit ZIP out of a free-typed address, preferring one after "TX". */
export function extractZip(address: string): string | null {
  const afterTx = address.match(/\b(?:TX|Texas)\b[\s,]*(\d{5})(?:-\d{4})?\b/i);
  if (afterTx) return afterTx[1];
  const all = [...address.matchAll(/\b(\d{5})(?:-\d{4})?\b/g)];
  return all.length ? all[all.length - 1][1] : null;
}

const STATE_AT_END =
  /(?:,\s*|\s)(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]|Texas)$/i;

/** Combine a typed street address with a ZIP without duplicating the state or an existing ZIP. */
export function formatManualAddress(address: string, zip: string): string {
  const trimmed = address.trim().replace(/[,\s]+$/g, "");
  const normalized = normalizeZip(zip) ?? zip.trim();
  if (extractZip(trimmed)) return trimmed;
  if (STATE_AT_END.test(trimmed)) return `${trimmed} ${normalized}`;
  return `${trimmed}, TX ${normalized}`;
}

export function classifyZip(zip: string): ZipAreaStatus {
  const z = normalizeZip(zip);
  if (!z) return "unknown";
  if (IN_AREA_ZIPS[z]) return "in_area";
  if (EXTENDED_AREA_ZIPS[z]) return "extended_area";
  // Other DFW-area ZIPs (75xxx / 76xxx): let them sign up; Emma confirms by hand.
  if (/^7[56]\d{3}$/.test(z)) return "unknown";
  // Clearly outside Texas / DFW.
  return "too_far";
}

export function cityForZip(zip: string): string | null {
  const z = normalizeZip(zip);
  if (!z) return null;
  return IN_AREA_ZIPS[z] ?? EXTENDED_AREA_ZIPS[z] ?? null;
}
