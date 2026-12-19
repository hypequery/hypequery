import { PatternCallout } from '@/components/home/PatternCallout';
import Footer from '@/components/Footer';
import Navigation from '@/components/Navigation';
import { softwareApplicationSchema } from '@/data/product';
import { getPostBySlug } from '@/lib/blog-cms';
import { getGithubStars } from '@/lib/github-stars';
import { getNpmDownloadCounts } from '@/lib/npm-downloads';
import { AnnouncementBanner, Hero, FinalCTA } from '@/components/home';
import { FeatureGrid } from '@/components/home/FeatureGrid';
import { ProductExplainer } from '@/components/home/ProductExplainer';
import { QueryBuilder } from '@/components/home/QueryBuilder';
import { RunsWhereYourAppRuns } from '@/components/home/RunsWhereYourAppRuns';
import { StaticCode } from '@/components/home/StaticCode';
import { absoluteUrl } from '@/lib/site';
import type { Metadata } from 'next';

// The canonical must be a string here. Next.js treats a URL object as a base and
// resolves the route's own pathname against it, which is how pages inherit a
// self-canonical from the root layout. On Vercel the homepage's pathname is
// `/index`, so the inherited value rendered as https://hypequery.com/index.
export const metadata: Metadata = {
  alternates: { canonical: absoluteUrl('/').toString() },
};

// The definition behind the explainer diagram: orders, scoped by tenant, joined to customers.
const MODEL_CODE = `
export const orders = dataset('orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  dimensions: {
    country: dimension.string(),
    plan: dimension.string(),
  },
  measures: {
    revenue: measure.sum('amount'),
    orderCount: measure.count('id'),
  },
  relationships: {
    customer: belongsTo(() => customers, {
      from: 'customer_id',
      to: 'id',
    }),
  },
});
`;

const softwareSchema = {
  '@context': 'https://schema.org',
  ...softwareApplicationSchema,
};

// The banner links here, so it shows only once the post is published.
const LAUNCH_POST_SLUG = 'introducing-hypequery-python';

export default async function Home() {
  const [launchPost, npmDownloads, stars] = await Promise.all([
    getPostBySlug(LAUNCH_POST_SLUG),
    getNpmDownloadCounts(),
    getGithubStars(),
  ]);

  return (
    <div className="min-h-screen bg-bg text-text">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareSchema) }}
      />
      {launchPost && <AnnouncementBanner href={`/blog/${LAUNCH_POST_SLUG}`} />}
      <Navigation hasBanner={Boolean(launchPost)} />
      <main data-homepage className={launchPost ? 'pt-[104px]' : 'pt-[62px]'}>
        <Hero npmDownloads={npmDownloads} stars={stars} />
        <PatternCallout />
        <ProductExplainer modelCode={<StaticCode code={MODEL_CODE} />} />
        <RunsWhereYourAppRuns />
        <FeatureGrid />
        <QueryBuilder />
        <FinalCTA />
      </main>
      <Footer />
    </div>
  );
}
