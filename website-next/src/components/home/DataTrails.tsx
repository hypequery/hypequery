export function DataTrails({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 1440 540" preserveAspectRatio="none" fill="none" aria-hidden="true">
      {Array.from({ length: 19 }, (_, i) => {
        const offset = i - 9;
        const solid = i % 6 === 0;
        return (
          <path
            key={i}
            d={`M-50 ${165 + offset * 22} C550 ${235 + offset * 38} 760 ${720 - offset * 15} 1490 ${100 + offset * 32}`}
            strokeWidth={solid ? 0.8 : i % 3 === 0 ? 2.5 : 1.6}
            strokeDasharray={solid ? undefined : i % 4 === 0 ? '5 14' : '0.1 10'}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            opacity={solid ? 0.42 : 0.72}
          />
        );
      })}
    </svg>
  );
}
