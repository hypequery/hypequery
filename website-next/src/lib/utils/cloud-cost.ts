// ClickHouse Cloud, AWS us-east-1. Review alongside the pricing guide.
export const computeRates = { Basic: 0.2181, Scale: 0.2985, Enterprise: 0.3903 };
export const storageRate = 25.30;

export function estimateCloudCost(plan: keyof typeof computeRates, units: number, hours: number, tb: number) {
  if (![units, hours, tb].every(Number.isFinite) || units < 1 || hours < 0 || hours > 744 || tb < 0) return null;
  if (plan === 'Basic' && (units > 1.5 || tb > 1)) return null;
  const compute = computeRates[plan] * units * hours;
  const storage = storageRate * tb;
  const total = compute + storage;
  return Number.isFinite(total) ? { compute, storage, total } : null;
}
