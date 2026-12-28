import { after } from 'next/server';
import { handleInstanceReport } from '@/lib/telemetry/instances';

export const runtime = 'nodejs';
export const maxDuration = 10;

export async function POST(request: Request): Promise<Response> {
  return handleInstanceReport(request, callback => after(callback));
}
