import { OG_SIZE, renderBrandImage } from '@/lib/og/brand-card';

export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'hypequery — Open-source analytics layer for ClickHouse';

export default function Image() {
  return renderBrandImage({
    title: 'Open-source analytics layer for ClickHouse',
    eyebrow: 'TypeScript · Python · Open source',
  });
}
