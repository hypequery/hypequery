/**
 * The Umami/PostHog event name for a tracked call-to-action link. A link to a
 * section of the same page is navigation, not a conversion, so it is counted
 * as `section_jump` and kept out of `cta_click`.
 */
export function ctaEventName(href: string): 'cta_click' | 'section_jump' {
  return href.startsWith('#') ? 'section_jump' : 'cta_click';
}
