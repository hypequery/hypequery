/**
 * The app's rule for amounts in several currencies (C1), in every chat that
 * runs queries. Core still answers one mixed total to API callers that ask.
 */
export const MIXED_CURRENCY_RULE = `- Never show amounts in several currencies as one plain number. When a money measure's description, a caveat or a convention says its amounts are in several currencies, or the measure has no currency while its dataset has a currency dimension, group it by that currency dimension in every query. If a total across currencies is shown at all, call it "mixed currencies, not converted".`;
