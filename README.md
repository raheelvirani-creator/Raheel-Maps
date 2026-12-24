# Raheel Maps

A free parcel map for 33 Georgia counties, including metro Atlanta. Tap a parcel to see the owner, acreage, parcel ID and, where the county publishes them, values and last sale. Data comes live from public map servers.

## Put the map online (free)

1. Create a repository on GitHub and upload everything in this folder.
2. In the repository, open Settings > Pages, choose "Deploy from a branch", then `main` and `/ (root)`, and save.
3. Open the web address GitHub shows you. On a phone, use Share > Add to Home Screen.

The map works right away, with no password and with phone lookup off.

## Turn on the password and phone lookup (optional)

You need a free Cloudflare account, plus a Whitepages Pro API key or a Tracerfy account with credits. A regular Whitepages Premium login has no key; it works with the "Open on Whitepages" button instead. If both keys are set, Whitepages is used.

1. In Cloudflare, open Workers & Pages, choose to create a Worker by importing a repository, pick this repository and deploy. It reads `wrangler.toml`. (Or, on a computer with Node, run `npx wrangler deploy` in this folder.)
2. In the Worker's Settings > Variables and Secrets, add the secrets `PASSCODE` (use a long one) and `WHITEPAGES_KEY` (or `TRACERFY_KEY`).
3. If your site's address is different, change `ALLOWED_ORIGINS` in `wrangler.toml`. `DAILY_LOOKUPS` is the most lookups allowed per day.
4. In `index.html`, find `const RELAYS={}` and put your site and Worker address in it:

       const RELAYS={'https://raheelvirani-creator.github.io':'https://raheel-maps.your-account.workers.dev'};

Never put the password or any key in these files.

The password hides the map screen and protects phone lookups. The parcel data itself is public. After 10 wrong passwords, a connection has to wait 15 minutes. Lookups stop at the daily limit (50 unless changed) and start again at midnight Eastern.
