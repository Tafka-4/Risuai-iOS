# Risuai Node Server

> Warning: Node server may be deprecated in future versions, replaced with [Hono](https://hono.dev/) based server which could run in multiple environments including nodejs, deno, and serverless platforms such as Cloudflare Workers, Vercel Edge Functions, etc.

This is the Node.js server for Risuai, for self-hosting purposes, who want to run Risuai on their own server remotely, without using official server for privacy or other reasons.

To change the server password, open **Settings → Account & Files → Change private server password** in a signed-in browser. Use 12–256 characters. That browser stays signed in; other browsers must sign in again with the new password. This does not change your Risu account password.

Server storage supports files up to **2 GiB each**. For `.risum` imports this applies to each asset, not the whole module. Keep the browser open until import finishes. If interrupted, select the file again; incomplete uploads do not replace saved files.

With shared saves, `.risum` imports group small assets into uploads of up to 48 files or 8 MiB. Reimporting skips files in these batches already stored under the same content hash and size. Larger assets stream separately.

With shared saves, the private server downloads Realm CharX cards directly. Images and other bundled assets stay on the server instead of travelling through your phone. Realm sees the server's network address for these downloads. Keep the app open to finish importing the card and review any permission prompts.