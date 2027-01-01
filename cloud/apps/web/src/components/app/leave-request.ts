"use client";

/**
 * Asks the open page before the app's own buttons (the sidebar's chats, the
 * draft switcher) navigate away from it. A page with unsaved changes holds
 * the request and goes there itself once the member has decided
 * (`useLeaveGuard`). Links need no call: the guard sees their clicks.
 */
const LEAVE_REQUEST = "hypequery:leave-request";

/** Whether the page lets go; false when it took the request over. */
export const mayLeave = (href: string) =>
  window.dispatchEvent(new CustomEvent<string>(LEAVE_REQUEST, { detail: href, cancelable: true }));

/** Holds every leave request, handing over where it was going. Returns how to stop. */
export function holdLeaveRequests(hold: (href: string) => void) {
  const onRequest = (event: Event) => {
    event.preventDefault();
    hold((event as CustomEvent<string>).detail);
  };
  window.addEventListener(LEAVE_REQUEST, onRequest);
  return () => window.removeEventListener(LEAVE_REQUEST, onRequest);
}
