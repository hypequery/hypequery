import Link from 'next/link';

export function AnnouncementBanner({ href }: { href: string }) {
  return (
    <div className="fixed top-0 left-0 right-0 z-[60] h-[42px] bg-[#383e88] text-white">
      <Link
        href={href}
        className="flex h-full min-w-0 items-center justify-center px-4 text-center text-[13px] font-medium transition hover:opacity-90"
      >
        <span>
          <span className="font-semibold">hypequery for Python is here</span>
          <span className="max-lg:hidden"> · Serve ClickHouse datasets from FastAPI, Django, or Flask.{' '}
            <span className="underline underline-offset-2">Read the launch post</span>
          </span>{' '}→
        </span>
      </Link>
    </div>
  );
}
