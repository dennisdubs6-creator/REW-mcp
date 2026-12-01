/**
 * The web app's one page. The scripts in `client/` build everything inside
 * `#app`; this is only the shell they load into.
 */

/** A speaker cone, drawn in the accent colour, as the tab icon. */
const ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E" +
  "%3Crect width='32' height='32' rx='7' fill='%230b6b50'/%3E" +
  "%3Cpath d='M5 21c4-11 7-11 10-2s6 3 12-8' fill='none' stroke='%23fff' stroke-width='2.6' stroke-linecap='round'/%3E%3C/svg%3E";

/** The page, carrying the token its scripts send back with every request. */
export function pageHtml(token: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="rew-web-token" content="${token}">
<title>REW MCP</title>
<link rel="icon" href="${ICON}">
<link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
<div id="app"><noscript>This page needs JavaScript. It loads nothing from the network: only from this server, on your computer.</noscript></div>
<script type="module" src="/assets/main.js"></script>
</body>
</html>
`;
}
