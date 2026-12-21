const LINK = /<link rel="stylesheet" href="(\/api\/render\/stylesheet\/[^"]+)" \/>/;

/**
 * A rendered frame links its compiled sheet from the daemon. A test that loads
 * the HTML as content has no URL to resolve that against, so it hands the page
 * the sheet the frame would have fetched.
 */
export async function inlineLinkedSheet(
  app: { fetch(req: Request): Response | Promise<Response> },
  html: string,
): Promise<string> {
  const link = html.match(LINK);
  if (!link?.[1]) return html;
  const css = await (await app.fetch(new Request(`http://localhost${link[1]}`))).text();
  return html.replace(link[0], () => `<style>${css}</style>`);
}
