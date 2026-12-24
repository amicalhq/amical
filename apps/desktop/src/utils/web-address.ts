/** Whether an address that a model wrote can open in the browser. */
export const isWebAddress = (url: string): boolean =>
  /^https?:$/.test(URL.parse(url)?.protocol ?? "");
