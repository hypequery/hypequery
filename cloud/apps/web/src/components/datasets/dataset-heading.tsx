"use client";
import { createContext, useContext, type ReactNode } from "react";

/**
 * A dataset page's title and badges, drawn by its table at the start of the
 * table's toolbar row so the page has one header row, not two (DatasetDetail).
 */
const DatasetHeading = createContext<ReactNode>(null);

export const DatasetHeadingProvider = DatasetHeading.Provider;

export function useDatasetHeading() {
  return useContext(DatasetHeading);
}
