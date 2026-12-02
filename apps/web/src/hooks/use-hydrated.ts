"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False during server rendering and hydration, true afterwards. Values that depend on
 * the browser (time zone, current time) must only be rendered once this is true;
 * otherwise the server HTML and the first client render differ (React error #418).
 */
export function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
