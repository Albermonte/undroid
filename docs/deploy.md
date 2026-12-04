# Deploy

`pnpm run build` writes the static site to `.build/site`. The disk images become 1 MiB pieces that the page's service worker reads, and the `/data` template becomes 16 MiB parts that the page joins, since Cloudflare serves files of at most 25 MiB. `pnpm run deploy` publishes the site with the Worker in `cloudflare/worker.js`, which also relays the guest's network.

The site is undroid.run. Pushes to `main` deploy through Workers Builds, Cloudflare's Git integration for the Worker `undroid`. Its build command is `pnpm run build:ci` and its deploy command is `pnpm wrangler deploy`.

The files in `run/` are not in git. `images.json` pins each one by SHA-256, and the build downloads them from a GitHub release. After you rebuild the kernel or the images, run `pnpm run publish-images`: it uploads `run/`'s files as a new release and rewrites `images.json`. Commit that file, and the next push deploys the new images.

Before the first deploy, set the Worker secret `WISP_SECRET` to a random value. Without it the relay answers 503.

```sh
openssl rand -base64 32 | pnpm wrangler secret put WISP_SECRET
```
