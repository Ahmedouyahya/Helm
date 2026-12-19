interface Brand {
  brand: string;
  version: string;
}
type Nav = Pick<Navigator, "userAgent"> & { userAgentData?: { brands: Brand[] }; brave?: unknown };

export interface BrowserInfo {
  /** "Brave 158", "Microsoft Edge 140", "Google Chrome 141", "Chromium" */
  label: string;
  name: string;
  /** Chromium engine version, "" when unknown */
  version: string;
}

/** Which Chromium browser runs the extension, from UA client hints with a user-agent fallback. */
export function browserInfo(nav: Nav = navigator as Nav): BrowserInfo {
  const brands = nav.userAgentData?.brands ?? [];
  const brand = brands.find((b) => !/Not.?A.?Brand|Chromium/i.test(b.brand));
  const engine = brands.find((b) => /Chrom/i.test(b.brand))?.version ?? /Chrome\/(\d+)/.exec(nav.userAgent)?.[1] ?? "";
  let label = brand ? `${brand.brand} ${brand.version}` : engine ? `Chrome ${engine}` : "Chromium";
  // Brave reports itself as Chrome in client hints unless it is detected directly
  if (nav.brave) label = label.replace(/^(Chromium|Chrome|Google Chrome)/, "Brave");
  return { label, name: label.split(" ")[0] ?? "Chromium", version: engine };
}
