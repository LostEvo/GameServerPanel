export const SIDEBAR_COOKIE = "gsp_sidebar";

export function isSidebarCollapsed(cookieValue: string | undefined): boolean {
  return cookieValue === "collapsed";
}
