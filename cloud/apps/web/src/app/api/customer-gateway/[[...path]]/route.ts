import { dispatchCustomerGatewayRequest } from "@/lib/customer-gateway/router";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// MCP's `ask` runs a whole assistant turn, as do the embed's threads.
export const maxDuration = 300;

export const GET = dispatchCustomerGatewayRequest;
export const POST = dispatchCustomerGatewayRequest;
export const PUT = dispatchCustomerGatewayRequest;
export const PATCH = dispatchCustomerGatewayRequest;
export const DELETE = dispatchCustomerGatewayRequest;
export const OPTIONS = dispatchCustomerGatewayRequest;
