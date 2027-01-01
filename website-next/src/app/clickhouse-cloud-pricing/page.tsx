import type { Metadata } from 'next';
import { CostCalculator } from './cost-calculator';
import { computeRates, storageRate } from '@/lib/utils/cloud-cost';
import Link from 'next/link';
import { HubFaq, HubSection, HubShell, HubSources, HubTable } from '@/components/hub-page';
import { HubNextStep } from '@/components/hub-next-step';
import { marketing } from '@/components/ui/marketing';
import { absoluteUrl, ogImage } from '@/lib/site';
import { faqJsonLd, techArticleJsonLd, type FaqItem } from '@/lib/structured-data';
import { updatedFor } from '@/data/page-dates';

// RE-VERIFY QUARTERLY. Every ClickHouse Cloud figure below comes from clickhouse.com/pricing
// (AWS us-east-1, list prices); EC2 and EBS figures come from AWS's us-east-1 on-demand rates. Re-check them, update VERIFIED_ON and this page's date in
// src/data/page-dates.ts. Next check due: March 2027.
const PATH = '/clickhouse-cloud-pricing';
const TITLE = 'ClickHouse Pricing Calculator | Cloud vs Self-Hosted Costs';
const DESCRIPTION =
  'Estimate monthly ClickHouse Cloud compute and storage charges for Basic, Scale or Enterprise. Compare always-on and part-time workloads with self-hosted costs.';
const PUBLISHED = '2026-11-14';
const UPDATED = updatedFor(PATH);
const VERIFIED_ON = 'December 31, 2026';
// Altinity's page could not be re-read on VERIFIED_ON, so its row keeps this date.
const ALTINITY_CHECKED = 'November 14, 2026';
// EC2 and EBS rates for the self-hosting table were read on this date.
const SELF_HOSTED_CHECKED = 'November 25, 2026';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: absoluteUrl(PATH) },
  openGraph: {
    type: 'article',
    url: absoluteUrl(PATH),
    title: TITLE,
    description: DESCRIPTION,
    images: ogImage('ClickHouse Cloud pricing'),
  },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
};

const inlineLink =
  'font-medium text-text underline decoration-border-strong underline-offset-4 transition hover:text-accent hover:decoration-accent';
const extLink = 'underline decoration-border-strong underline-offset-4 hover:text-accent';

const PRICING_URL = 'https://clickhouse.com/pricing';

const planRows = [
  ['Basic', `$${computeRates.Basic}`, `$${storageRate.toFixed(2)}`, 'Up to 1 TB storage, 8 to 12 GiB total memory, 1 replica, daily backups kept 1 day', 'Testing ideas and starter projects'],
  ['Scale', `$${computeRates.Scale}`, `$${storageRate.toFixed(2)}`, 'Unlimited storage, configurable memory, 1 or more replicas, compute-compute separation, private networking, automatic vertical scaling', 'Production workloads'],
  ['Enterprise', `$${computeRates.Enterprise}`, `$${storageRate.toFixed(2)}`, 'Everything in Scale plus SAML SSO, private regions, CMEK, scheduled upgrades, HIPAA and PCI compliance', 'Very large or regulated workloads'],
];

const exampleRows = [
  ['One Basic compute unit running all month', '730 hours × $0.2181', 'about $159', 'The always-on floor for the smallest service'],
  ['One Basic compute unit used 8 hours a day on 22 working days', '176 hours × $0.2181', 'about $38', 'Assumes the service idles to zero the rest of the time; idling starts after a period of inactivity'],
  ['One Scale compute unit running all month', '730 hours × $0.2985', 'about $218 per unit', 'Multiply by units per replica, then by replicas'],
  ['One Enterprise compute unit running all month', '730 hours × $0.3903', 'about $285 per unit', 'Multiply by units per replica, then by replicas'],
  ['Storage for 1 TB of raw data', '~100 GB compressed (ClickHouse cites ~10× compression) × $25.30 per TB', 'about $2.53', 'Plus backups at the same per-TB rate'],
];

const alternativeRows = [
  ['ClickHouse Cloud', 'Usage: compute-unit-hours plus storage', '$300 in credits for 30 days, then pay as you go', <Link key="mcs" href="/blog/managed-clickhouse-services-compared" className={extLink}>managed services compared</Link>],
  ['Tinybird', 'Plan sized in vCPUs plus overages', 'Free plan; Developer from $25/month', <Link key="tb" href="/compare/clickhouse-cloud-vs-tinybird" className={extLink}>ClickHouse Cloud vs Tinybird</Link>],
  ['Aiven for ClickHouse', 'Hourly rate per service plan', 'Developer tier $43/month', <Link key="ai" href="/blog/managed-clickhouse-services-compared" className={extLink}>managed services compared</Link>],
  ['Altinity.Cloud', 'Hourly per server and per vCPU, plus storage per GB, by provider and region', 'Free trial; rates from the calculator on its pricing page', <Link key="al" href="/blog/managed-clickhouse-services-compared" className={extLink}>managed services compared</Link>],
  ['Self-hosted ClickHouse', 'Open source (Apache 2.0)', 'No licence fee; you pay for servers and operations', <a key="oss" href="https://github.com/ClickHouse/ClickHouse" rel="noopener nofollow" className={extLink}>github.com/ClickHouse</a>],
];

// Same workload both ways: 32 GiB RAM and 8 vCPU per replica, 500 GB of compressed data, us-east-1.
// m7i.2xlarge = 8 vCPU / 32 GiB at $0.4032/hour on demand; gp3 = $0.08 per GB-month. Cloud Scale = $0.2985 per
// unit-hour, 4 units (32 GiB) per replica. Scale and Enterprise allow one replica of any size since the docs added
// "large single-replica services"; the higher SLA needs two.
const selfHostedRows = [
  ['Self-hosted, one server', '1 × m7i.2xlarge (730 h × $0.4032) + 500 GB gp3 (× $0.08)', 'about $334', 'No replica and no failover. Backups, monitoring and upgrades are yours to run'],
  ['Self-hosted, two replicas', '2 × the server above', 'about $668', 'Plus ClickHouse Keeper (usually three small nodes) to coordinate replication'],
  ['ClickHouse Cloud Scale, one replica, always on', '1 replica × 4 units × 730 h × $0.2985 + 0.5 TB × $25.30', 'about $884', 'Backups and upgrades included. No second replica to fail over to'],
  ['ClickHouse Cloud Scale, two replicas, always on', '2 replicas × 4 units × 730 h × $0.2985 + 0.5 TB × $25.30', 'about $1,756', 'Replication, backups and upgrades included'],
  ['ClickHouse Cloud Scale, two replicas, 8 h × 22 days', '2 replicas × 4 units × 176 h × $0.2985 + 0.5 TB × $25.30', 'about $433', 'Only if the service idles to zero outside working hours'],
];

const faqItems: FaqItem[] = [
  {
    question: 'How much does ClickHouse Cloud cost?',
    answer:
      'Compute is billed per minute in compute units of 8 GiB RAM and 2 vCPUs. On AWS us-east-1 the rate is $0.2181 per unit-hour on Basic, $0.2985 on Scale and $0.3903 on Enterprise. Storage is $25.30 per TB-month of compressed data on every plan. One Basic unit running all month is about $159 of compute. A production-sized Scale service with 500 GB of data and 32 GiB of memory per replica is about $884 a month on one replica, or $1,756 on two (64 GiB in total). Prices checked on clickhouse.com/pricing on December 31, 2026.',
  },
  {
    question: 'Is ClickHouse free?',
    answer:
      'The ClickHouse database is open source under the Apache 2.0 licence, so self-hosting it has no licence fee: you pay for servers, storage and the time to run them. ClickHouse Cloud, the managed service from ClickHouse Inc., is paid, with $300 in trial credits for 30 days.',
  },
  {
    question: 'Is self-hosted ClickHouse cheaper than ClickHouse Cloud?',
    answer:
      'On infrastructure alone, usually, for a service that runs all day. In our us-east-1 example, two m7i.2xlarge replicas with 500 GB of gp3 storage cost about $668 a month against about $1,756 for the same memory on ClickHouse Cloud Scale. With one replica each, it is about $334 against $884. A two-replica Cloud service that idles outside working hours came to about $433.',
  },
  {
    question: 'What does self-hosting ClickHouse cost once you count engineering time?',
    answer:
      'In our two-replica example, self-hosting saves about $1,088 a month on infrastructure. At an engineering cost of $100 an hour, that pays for about 11 hours a month of upgrades, backups, monitoring and incidents. With one replica the saving is about $550, or 5.5 hours. If running ClickHouse takes your team longer than that, ClickHouse Cloud is cheaper.',
  },
  {
    question: 'Is there a free tier for ClickHouse Cloud?',
    answer:
      'There is a free trial rather than a free tier. Every new organization gets $300 in credits for 30 days, then moves to pay as you go. The open-source ClickHouse distribution is free to self-host.',
  },
  {
    question: 'What is a ClickHouse Cloud compute unit?',
    answer:
      'One compute unit is 8 GiB of RAM and 2 vCPUs. Compute is metered per minute and billed per compute-unit-hour at the rate for your plan, cloud provider and region.',
  },
  {
    question: 'Does ClickHouse Cloud charge when the service is idle?',
    answer:
      'Not for compute: it scales down to zero after a period of inactivity and wakes on the next query or insert. Storage is billed continuously for the data you keep.',
  },
  {
    question: 'How is ClickHouse Cloud storage billed?',
    answer:
      'On the compressed size of your data in object storage, plus backups at the same per-TB rate. ClickHouse says analytical data typically compresses around 10×, so 1 TB of raw data is often billed as roughly 100 GB.',
  },
  {
    question: 'What else appears on a ClickHouse Cloud bill?',
    answer:
      'Backups, ClickPipes ingestion, and data transfer. Public internet egress starts at $0.1152 per GB and inter-region egress at $0.0312 per GB. Ingress is free.',
  },
  {
    question: 'Is ClickHouse Cloud cheaper than Tinybird?',
    answer:
      'At the entry level, no. Tinybird has a free plan and a Developer plan from $25 a month (checked December 31, 2026), while one Basic ClickHouse Cloud unit running all month is about $159. A ClickHouse Cloud service that idles much of the day can cost less, and the two bill differently (compute minutes versus a plan sized in vCPUs), so compare on your own workload.',
  },
];

// Every vendor row was checked on VERIFIED_ON except Altinity (ALTINITY_CHECKED). Altinity publishes rates only through its
// calculator, so its row describes the billing units rather than a figure.
const sources = [
  { vendor: 'ClickHouse', urls: [PRICING_URL, 'https://clickhouse.com/docs/products/cloud/features/large-single-replica-services', 'https://clickhouse.com/docs/products/cloud/features/autoscaling/idling'] },
  { vendor: 'Tinybird', urls: ['https://www.tinybird.co/pricing'] },
  { vendor: 'Aiven', urls: ['https://aiven.io/clickhouse'] },
  { vendor: 'Altinity', urls: ['https://altinity.com/clickhouse-pricing/'] },
  { vendor: 'AWS', urls: ['https://aws.amazon.com/ec2/pricing/on-demand/', 'https://aws.amazon.com/ebs/pricing/'] },
];

export default function ClickHouseCloudPricingPage() {
  return (
    <HubShell
      path={PATH}
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'ClickHouse', href: '/clickhouse' },
        { label: 'ClickHouse Cloud pricing' },
      ]}
      eyebrow="Pricing"
      title="ClickHouse Cloud pricing calculator and self-hosted costs"
      updated={UPDATED}
      lead={
        <p>
          ClickHouse Cloud starts at about $159 a month for the smallest service running all day. A production service
          with 500 GB of data and 32 GiB of memory per replica costs about $884 a month on one replica, or $1,756 on two
          (64 GiB in total).{' '}
          <a href="#self-hosted" className={inlineLink}>
            Self-hosting the same setup
          </a>{' '}
          costs about $334 or $668 in servers, plus your time to run it. Compute is billed per minute in units of 8 GiB
          RAM and 2 vCPUs: $0.2181 an hour on Basic, $0.2985 on Scale and $0.3903 on Enterprise. Storage is $25.30 per
          TB-month. New accounts get $300 in credits for 30 days. AWS us-east-1 rates, checked on{' '}
          <a href={PRICING_URL} rel="noopener nofollow" className={inlineLink}>
            clickhouse.com/pricing
          </a>{' '}
          on {VERIFIED_ON}.
        </p>
      }
      primaryCta={{ href: '#calculator', label: 'Estimate monthly cost', target: 'ch_pricing_calculator' }}
      secondaryCta={{ href: '/blog/managed-clickhouse-services-compared', label: 'Compare managed services', target: 'ch_pricing_compare' }}
      jsonLd={[
        techArticleJsonLd({ path: PATH, headline: TITLE, description: DESCRIPTION, datePublished: PUBLISHED, dateModified: UPDATED }),
        faqJsonLd(faqItems),
      ]}
    >
      <HubSection
        id="calculator"
        eyebrow="AWS us-east-1"
        title="Estimate your monthly ClickHouse Cloud bill"
        intro={<p>Use the total compute units across all replicas. Two replicas with four units each count as eight.
          For a service that scales up and down, use its average units while active.</p>}
      >
        <CostCalculator />
        <p className="mt-4 text-sm leading-6 text-text-muted">
          USD list rates for AWS us-east-1. This estimate covers compute and compressed storage only.
          Add backup storage, data transfer, ingestion and taxes separately. For other regions, check the{' '}
          <a href={PRICING_URL} className={inlineLink}>official rates</a>. See the{' '}
          <a href="#examples" className={inlineLink}>worked examples</a> for the assumptions.
        </p>
      </HubSection>
      <HubSection
        eyebrow="Plans"
        title="ClickHouse Cloud plans and prices"
        intro={
          <p>
            List prices for AWS us-east-1. Rates vary by cloud provider and region; storage is the same on every plan.
            Verified on {VERIFIED_ON}.
          </p>
        }
      >
        <HubTable
          caption={`ClickHouse Cloud plans, AWS us-east-1, verified ${VERIFIED_ON}`}
          columns={['Plan', 'Compute (per unit-hour)', 'Storage (per TB-month)', 'Includes', 'For']}
          rows={planRows}
        />
        <p className="mt-4 text-xs leading-5 text-text-dim">
          A compute unit is 8 GiB of RAM and 2 vCPUs, metered per minute. Data transfer is extra. Public internet egress
          starts at $0.1152 per GB and inter-region egress at $0.0312 per GB, and ingress is free. ClickPipes ingestion is priced
          by connector.
        </p>
      </HubSection>

      <HubSection
        id="examples"
        band
        eyebrow="Worked examples"
        title="What a month of ClickHouse Cloud costs"
        intro={
          <p>
            Compute dominates most bills, and whether a service idles decides how much of the month you pay for. These use
            the us-east-1 list rates and 730 hours a month. They are arithmetic on published prices, not quotes; the
            calculator on the pricing page rounds to the sizes you can actually provision.
          </p>
        }
      >
        <HubTable
          caption="ClickHouse Cloud monthly cost examples"
          columns={['Workload', 'Arithmetic', 'Monthly cost', 'Assumptions']}
          rows={exampleRows}
        />
      </HubSection>

      <HubSection
        id="self-hosted"
        eyebrow="Self-hosted"
        title="Self-hosted ClickHouse vs ClickHouse Cloud: what each costs"
        intro={
          <p>
            ClickHouse itself is free: the database is open source under Apache 2.0, so self-hosting has no licence fee.
            What you pay for is servers, disks and the time to run them. The table prices the same workload both ways
            on AWS us-east-1: 32 GiB of RAM and 8 vCPUs per replica and 500 GB of compressed data. Self-hosting uses
            an m7i.2xlarge at $0.4032 an hour on demand and gp3 storage at $0.08 per GB-month. Scale and Enterprise now
            allow a single replica of this size, so both setups are shown. AWS rates read on {SELF_HOSTED_CHECKED},
            ClickHouse rates on {VERIFIED_ON}.
          </p>
        }
      >
        <HubTable
          caption={`Self-hosted ClickHouse and ClickHouse Cloud monthly cost, AWS us-east-1`}
          columns={['Setup', 'Arithmetic', 'Monthly cost', 'What it leaves out']}
          rows={selfHostedRows}
        />
        <p className="mt-4 text-sm leading-6 text-text-muted">
          On infrastructure alone, self-hosting an always-on service cost about 38% of ClickHouse Cloud here. That
          saves about $550 a month with one replica and $1,088 with two. At $100 an hour for an engineer, the saving is
          gone after 5.5 or 11 hours of work a month. The self-hosted rows leave out ClickHouse Keeper, S3 for backups, monitoring, and the engineer who upgrades the
          cluster and responds when a node fails. Reserved instances or savings plans would lower the EC2 rows. A service that is busy only in working hours turns the
          comparison around, because Cloud compute scales to zero and an EC2 server bills every hour it runs. For
          hosted options other than ClickHouse Cloud, see the{' '}
          <Link href="/blog/managed-clickhouse-services-compared" className={inlineLink}>
            managed ClickHouse services comparison
          </Link>
          .
        </p>
      </HubSection>

      <HubNextStep location="ch_pricing_after_self_hosted" title="Not sure where you’ll host? Your application code can stay the same">
        <p>
          hypequery is a free, open-source layer for building product analytics on ClickHouse in TypeScript or Python.
          It runs on ClickHouse Cloud, self-hosted ClickHouse and chDB with the same code, so you can start on{' '}
          <Link href="/docs/chdb" className={inlineLink}>chDB</Link> with no server and choose your hosting later.
        </p>
      </HubNextStep>

      <HubSection
        band
        eyebrow="Keeping it down"
        title="How to keep a ClickHouse Cloud bill down"
        intro={
          <ul className="list-disc space-y-2 pl-5">
            <li>Let services idle. Compute scales to zero after inactivity, so intermittent workloads pay only for active minutes. ClickHouse doesn’t recommend idling for customer-facing features in frequent use, because a paused service has to wake before it answers.</li>
            <li>Run one replica where an outage is acceptable, such as staging or internal reporting. It halves compute, and you give up failover.</li>
            <li>Set a maximum autoscaling limit so an unexpected query load can’t grow compute without bound.</li>
            <li>Use Basic for development and testing; it is the cheapest rate and has the smallest limits.</li>
            <li>With compute-compute separation (Scale and Enterprise), several services share one copy of the data, so storage is billed once.</li>
            <li>Watch egress: serving query results to the public internet is billed per GB, while ingress is free.</li>
          </ul>
        }
      />

      <HubSection
        eyebrow="Alternatives"
        title="ClickHouse Cloud vs other ways to run ClickHouse"
        intro={
          <p>
            Entry points from each vendor’s own pricing page, checked on {VERIFIED_ON} (Altinity on {ALTINITY_CHECKED}). For more on each, see our{' '}
            <Link href="/blog/managed-clickhouse-services-compared" className={inlineLink}>
              managed ClickHouse services comparison
            </Link>
            . They bill on different units, so compare on your workload, not the headline number.
          </p>
        }
      >
        <HubTable
          caption="Ways to run ClickHouse and their published entry points"
          columns={['Option', 'Pricing model', 'Entry point', 'More']}
          rows={alternativeRows}
        />
      </HubSection>

      <HubSection band eyebrow="Using it" title="Building on ClickHouse Cloud">
        <div className={marketing.card}>
          <p className="text-sm leading-6 text-text-muted">
            hypequery runs on ClickHouse Cloud, self-hosted ClickHouse and chDB with the same code. It adds typed datasets,
            tenant-scoped APIs and MCP tools in your own TypeScript or Python backend, at no licence cost. See{' '}
            <Link href="/clickhouse-typescript" className={inlineLink}>
              the TypeScript client for ClickHouse Cloud
            </Link>{' '}
            and{' '}
            <Link href="/clickhouse-python" className={inlineLink}>
              ClickHouse Python clients
            </Link>
            .
          </p>
        </div>
      </HubSection>

      <HubSection eyebrow="Questions" title="ClickHouse pricing FAQ">
        <HubFaq items={faqItems} />
      </HubSection>

      <HubSources checkedOn={`${VERIFIED_ON}, except Altinity (${ALTINITY_CHECKED}) and AWS (${SELF_HOSTED_CHECKED})`} sources={sources} />
    </HubShell>
  );
}
