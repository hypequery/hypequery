"use client";

import { createContext, useContext, type ReactNode } from "react";

import { HOSTED_CUSTOMER_DOMAIN } from "@/lib/endpoints/customer-host";

/** A project's address is `{scheme}{slug}.{domain}`. */
export type CustomerAddress = { readonly scheme: string; readonly domain: string };

const CustomerDomainContext = createContext<CustomerAddress>({
  scheme: "https://",
  domain: HOSTED_CUSTOMER_DOMAIN,
});

/**
 * The scheme and domain around a project's slug, read on the server per
 * request (decision 0034 §8): `https://` and `hypequery.app`, or a self-hosted
 * instance's own.
 */
export function CustomerDomainProvider({
  address,
  children,
}: {
  address: CustomerAddress;
  children: ReactNode;
}) {
  return (
    <CustomerDomainContext.Provider value={address}>{children}</CustomerDomainContext.Provider>
  );
}

export function useCustomerDomain(): CustomerAddress {
  return useContext(CustomerDomainContext);
}
