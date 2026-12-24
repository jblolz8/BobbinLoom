export const HOME_TABS = [
  "playthroughs",
  "scenarios",
  "characters",
  "lorebooks",
  "personas",
  "docs",
] as const;

export type HomeTab = (typeof HOME_TABS)[number];

export type AppRoute =
  | { view: "home"; tab: HomeTab }
  | { view: "play"; playthroughId: string };

const HOME_TAB_SET = new Set<string>(HOME_TABS);

export function isHomeTab(value: string | null | undefined): value is HomeTab {
  return typeof value === "string" && HOME_TAB_SET.has(value);
}

/**
 * Parse the active route from a URL query string (`window.location.search`).
 * - `?play=<id>` opens Play view for that playthrough ID.
 * - `?tab=<tab>` opens Home view on the validated tab.
 * - Missing or unknown params safely default to `{ view: "home", tab: "playthroughs" }`.
 */
export function parseRouteFromSearch(search: string): AppRoute {
  const params = new URLSearchParams(search);
  const rawPlay = params.get("play")?.trim();
  if (rawPlay) {
    return { view: "play", playthroughId: rawPlay };
  }
  const rawTab = params.get("tab")?.trim();
  if (isHomeTab(rawTab)) {
    return { view: "home", tab: rawTab };
  }
  return { view: "home", tab: "playthroughs" };
}

/**
 * Format an `AppRoute` back into a clean root-relative URL.
 * Always keeps `pathname === "/"` so both Vite dev and Fastify static prod
 * serve the painted HTML shell identically without extra path-rewriting rules.
 */
export function routeToUrl(route: AppRoute): string {
  if (route.view === "play") {
    const params = new URLSearchParams();
    params.set("play", route.playthroughId);
    return `/?${params.toString()}`;
  }
  if (route.tab === "playthroughs") {
    return "/";
  }
  const params = new URLSearchParams();
  params.set("tab", route.tab);
  return `/?${params.toString()}`;
}

export function routesEqual(a: AppRoute, b: AppRoute): boolean {
  if (a.view !== b.view) return false;
  if (a.view === "play" && b.view === "play") {
    return a.playthroughId === b.playthroughId;
  }
  if (a.view === "home" && b.view === "home") {
    return a.tab === b.tab;
  }
  return false;
}
