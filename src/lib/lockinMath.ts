export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804 * Math.exp((-x * x) / 2);
  const p =
    d *
    t *
    (0.3193815 +
      t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export function normalPdf(x: number): number {
  return 0.3989422804 * Math.exp(-0.5 * x * x);
}

export function lockDp(
  mu: number,
  sigma: number,
  qs: number[],
  opps?: number[]
): { ev: number; thresholds: number[] } {
  const n = qs.length;
  if (n === 0) return { ev: 0, thresholds: [] };
  const s = Math.max(sigma, 1e-6);
  let value = 0;
  const thresholds = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    thresholds[i] = value;
    const q = Math.max(0, Math.min(1, qs[i]));
    const mui = mu + (opps?.[i] ?? 0);
    if (i === n - 1) {
      value = q * mui;
    } else {
      const z = (value - mui) / s;
      const cdf = normalCdf(z);
      const phi = normalPdf(z);
      value = q * (mui * (1 - cdf) + s * phi + value * cdf) + (1 - q) * value;
    }
  }
  return { ev: value, thresholds };
}

export function probBeatInRemaining(score: number, mu: number, sigma: number, qs: number[]): number {
  if (!qs.length) return 0;
  const s = Math.max(sigma, 1e-6);
  const pSingle = 1 - normalCdf((score - mu) / s);
  let pFailAll = 1;
  for (const q of qs) {
    const pq = Math.max(0, Math.min(1, q)) * pSingle;
    pFailAll *= 1 - pq;
  }
  return 1 - pFailAll;
}
