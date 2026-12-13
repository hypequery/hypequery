'use client';

import { useState } from 'react';
import { computeRates, estimateCloudCost } from '@/lib/utils/cloud-cost';
import { marketing } from '@/components/ui/marketing';

const field = 'mt-2 block w-full rounded-md border border-border-strong bg-transparent px-3 py-2 text-base text-text focus-visible:outline-accent';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function CostCalculator() {
  const [plan, setPlan] = useState<keyof typeof computeRates>('Scale');
  const [units, setUnits] = useState('8');
  const [hours, setHours] = useState('730');
  const [tb, setTb] = useState('0.5');
  const cost = units && hours && tb ? estimateCloudCost(plan, Number(units), Number(hours), Number(tb)) : null;

  return (
    <div className={marketing.card}>
      <div className="grid gap-4 text-sm text-text-muted sm:grid-cols-2 lg:grid-cols-4">
        <label>Plan
          <select className={field} value={plan} onChange={(event) => setPlan(event.target.value as keyof typeof computeRates)}>
            {Object.keys(computeRates).map((name) => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label>Total compute units
          <input className={field} type="number" min="1" step="any" value={units} onChange={(event) => setUnits(event.target.value)} />
        </label>
        <label>Active hours per month
          <input className={field} type="number" min="0" max="744" step="any" value={hours} onChange={(event) => setHours(event.target.value)} />
        </label>
        <label>Compressed storage (TB)
          <input className={field} type="number" min="0" step="any" value={tb} onChange={(event) => setTb(event.target.value)} />
        </label>
      </div>
      <div className="mt-5 flex flex-wrap gap-4 text-sm text-text">
        <button type="button" className="underline underline-offset-4" onClick={() => setHours('730')}>Always on (730 h)</button>
        <button type="button" className="underline underline-offset-4" onClick={() => setHours('176')}>8 hours × 22 days (176 h)</button>
      </div>
      <output className="mt-6 block border-t border-border pt-5 text-sm text-text-muted" aria-live="polite">
        {cost ? (
          <>
            <strong className="mb-1 block text-2xl tabular-nums text-text">{usd.format(cost.total)} per month</strong>
            {usd.format(cost.compute)} compute + {usd.format(cost.storage)} storage
          </>
        ) : (
          <>Enter at least one unit, 0–744 active hours and nonnegative storage.
            {plan === 'Basic' && ' Basic supports up to 1.5 units and 1 TB. Reduce the workload or select another plan.'}</>
        )}
      </output>
    </div>
  );
}
