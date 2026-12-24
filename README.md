# Raheel Maps

A free parcel map for 33 Georgia counties, including metro Atlanta. Tap a parcel to see the owner, acreage, parcel ID and, where the county publishes them, values and last sale. Data comes live from public map servers.

## Put the map online (free)

1. Create a repository on GitHub and upload everything in this folder.
2. In the repository, open Settings > Pages, choose "Deploy from a branch", then `main` and `/ (root)`, and save.
3. Open the web address GitHub shows you. On a phone, use Share > Add to Home Screen.

The map works right away, with no password and with phone lookup off.

## Turn on the password and phone lookup (optional)

You need a Cloudflare account and a Tracerfy account with credits.

1. In this folder on a computer with Node installed run `npx wrangler deploy` and note the Worker address it prints.
2. In Cloudflare, open the Worker's Settings > Variables and Secrets and add the secrets `PASSCODE` (use a long one) and `TRACERFY_KEY`.
3. In `wrangler.toml`, add this above the `[[durable_objects.bindings]]` line, with your own site, then deploy again:

       [vars]
       ALLOWED_ORIGINS = "https://yourname.github.io"
       DAILY_LOOKUPS = "50"

4. In `index.html`, find `const RELAYS={}` and put your site and Worker address in it, then upload the changed file:

       const RELAYS={'https://yourname.github.io':'https://raheel-maps.your-account.workers.dev'};

Never put the password or the Tracerfy key in these files.

The password hides the map screen and protects phone lookups. The parcel data itself is public. After 10 wrong passwords, a connection has to wait 15 minutes. Lookups stop at the daily limit (50 unless changed) and start again at midnight Eastern.
