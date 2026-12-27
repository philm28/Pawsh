export type WalkDuration = 30 | 45;

export type BundleTier =
  | 'bundle_5'
  | 'bundle_10'
  | 'bundle_20'
  | 'bundle_5_30'
  | 'bundle_10_30'
  | 'bundle_20_30';

export interface BundleTierConfig {
  id: BundleTier;
  label: string;
  durationMinutes: WalkDuration;
  walksIncluded: number;
  monthlyPriceCents: number;
  regularPriceCents: number; // walksIncluded * standalone rate for this duration
}

export const BUNDLE_TIERS_45: BundleTierConfig[] = [
  { id: 'bundle_5', label: '5 Walks / mo', durationMinutes: 45, walksIncluded: 5, monthlyPriceCents: 24000, regularPriceCents: 25000 },
  { id: 'bundle_10', label: '10 Walks / mo', durationMinutes: 45, walksIncluded: 10, monthlyPriceCents: 45000, regularPriceCents: 50000 },
  { id: 'bundle_20', label: '20 Walks / mo', durationMinutes: 45, walksIncluded: 20, monthlyPriceCents: 80000, regularPriceCents: 100000 },
];

export const BUNDLE_TIERS_30: BundleTierConfig[] = [
  { id: 'bundle_5_30', label: '5 Walks / mo', durationMinutes: 30, walksIncluded: 5, monthlyPriceCents: 17000, regularPriceCents: 17500 },
  { id: 'bundle_10_30', label: '10 Walks / mo', durationMinutes: 30, walksIncluded: 10, monthlyPriceCents: 32000, regularPriceCents: 35000 },
  { id: 'bundle_20_30', label: '20 Walks / mo', durationMinutes: 30, walksIncluded: 20, monthlyPriceCents: 56000, regularPriceCents: 70000 },
];

export const BUNDLE_TIERS: BundleTierConfig[] = [...BUNDLE_TIERS_30, ...BUNDLE_TIERS_45];

export const BUNDLE_GROUPS: { durationMinutes: WalkDuration; title: string; tiers: BundleTierConfig[] }[] = [
  { durationMinutes: 30, title: '30-Minute Walk Bundles', tiers: BUNDLE_TIERS_30 },
  { durationMinutes: 45, title: '45-Minute Walk Bundles', tiers: BUNDLE_TIERS_45 },
];

export const DOG_SITTING_RATES = {
  checkin: { label: '30-Min Check-In', desc: 'A single drop-by visit for feeding, potty, and playtime', priceCents: 3500 },
  day: { label: 'Day Sitting', desc: '4 visits/day, 15 min each', priceCents: 10000 },
  overnight: { label: 'Overnight Sitting', desc: '3 visits + an overnight stay', priceCents: 12500 },
};

export function findBundleTier(tier: string | null | undefined): BundleTierConfig | undefined {
  return BUNDLE_TIERS.find(t => t.id === tier);
}

export function durationForTier(tier: BundleTier): WalkDuration {
  return findBundleTier(tier)?.durationMinutes ?? 45;
}

export function creditRateCents(tier: BundleTier): number {
  const cfg = findBundleTier(tier)!;
  return Math.round(cfg.monthlyPriceCents / cfg.walksIncluded);
}

export function creditsNeededFor(tier: BundleTier, priceCents: number): number {
  return Math.ceil(priceCents / creditRateCents(tier));
}

export function perWalkPriceCents(tier: BundleTierConfig): number {
  return Math.round(tier.monthlyPriceCents / tier.walksIncluded);
}

export function bundlePlanLabel(tier: string | null | undefined): string {
  const cfg = findBundleTier(tier);
  if (!cfg) return tier ?? 'Unknown plan';
  return `${cfg.durationMinutes}-min · ${cfg.label}`;
}
