# FOLIO Stock Media Import & License Provenance

**Status:** Implemented baseline — provider integrations require a user-deployed Worker and provider API credentials.  
**Date:** 2026-12-30  
**Decision owners:** FOLIO Studio

## Purpose

FOLIO supports local images/videos and externally hosted HTTPS media in image and video fills. This decision adds stock-media discovery and import without weakening the local-first project model or losing the origin and reuse terms of imported media.

The feature has four goals:

1. Search multiple stock-media catalogs from the existing Project Assets picker.
2. Keep provider API keys outside the browser, project AST, .flop, static exports, and ZIP bundles.
3. Capture creator, source, license, attribution, provider-guideline, and retrieval metadata when media is imported.
4. Include machine-readable and human-readable rights records alongside exported assets.

This is a provenance and compliance aid. It is not a legal opinion, rights warranty, or automated verification of model releases, trademarks, privacy/publicity rights, or ownership.

## Provider matrix

| Provider | Media | Search integration | Import behavior | Rights metadata |
|---|---|---|---|---|
| Pexels | Photos and videos | FOLIO Stock Media Worker | Worker downloads media into the project asset store | Pexels License, media page, creator/profile, provider guidelines, retrieval timestamp |
| Unsplash | Photos only | FOLIO Stock Media Worker | Store the API-returned hotlinked image URL; call the API download-tracking endpoint through the Worker before import | Unsplash License, source page, creator/profile attribution, API guidelines and retrieval timestamp |
| Pixabay | Photos and videos | FOLIO Stock Media Worker | Worker downloads media before import; do not permanently hotlink search-result images | Pixabay Content License, media page, creator, API guidelines and retrieval timestamp |
| Wikimedia Commons | Photos and supported MP4/WebM videos | Wikimedia Commons API directly | Store the public HTTPS source URL when no Worker is configured; with a Worker configured, download into the project asset store | Per-file license name and URL, file description page, artist/credit metadata, Commons reuse guidance and retrieval timestamp |

Only Commons results with a supported MIME type and an explicit HTTPS license URL are offered. A missing or non-HTTPS license URL is not converted into a guessed license.

### Provider-specific constraints

- **Pexels:** existing API keys can be configured as Worker secrets. As of 2026-12-30, Pexels had paused new API-key issuance, so FOLIO does not promise that every user can immediately obtain a key.
- **Unsplash:** use the photo URL returned by the API as the media URL. The import flow calls the photo download-tracking endpoint through the Worker for API download tracking. Attribution links point to Unsplash and the photographer's profile with FOLIO UTM parameters.
- **Pixabay:** search is cached at the Worker edge for 24 hours. Image downloads are proxied through the Worker rather than treated as permanent hotlinks.
- **Wikimedia Commons:** every file is treated independently. A file's own license short name, license URL, artist and credit fields are captured; no blanket Commons license is assumed.

Official references:
- Pexels API documentation: https://www.pexels.com/api/documentation/
- Pexels License: https://www.pexels.com/license/
- Unsplash API documentation: https://unsplash.com/documentation
- Unsplash API Guidelines: https://help.unsplash.com/en/articles/2511245-unsplash-api-guidelines
- Unsplash License: https://unsplash.com/license
- Pixabay API documentation: https://pixabay.com/api/docs/
- Pixabay Content License: https://pixabay.com/service/license-summary/
- Wikimedia Commons reuse guidance: https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia

## Architecture

### Asset provenance

AssetReference gains an optional provenance field. It is optional so existing project format v2 files remain valid.

The provenance snapshot records:

- provider and provider asset ID;
- original media URL and provider asset page URL;
- creator name and profile URL, when supplied;
- exact license name and license URL;
- attribution text and whether attribution is required;
- provider API-guideline URL;
- ISO-8601 retrieval timestamp.

No API credential, Worker secret, user token, or Authorization header is stored in this record.

Validation accepts only the known provider IDs and HTTPS source/license/profile URLs. Provider response content is treated as untrusted data; URLs and MIME types are checked before import.

### Stock Media Worker

The standalone Worker lives in workers/stock-media-proxy/ and deliberately has no production npm dependency.

Endpoints:

- GET /v1/search?provider=pexels|unsplash|pixabay&kind=image|video&q=...
- POST /v1/import — validates a provider-specific media host and streams a bounded media response to the editor.
- POST /v1/track-unsplash-download — triggers Unsplash API download tracking without exposing the access key.

Provider secrets are configured in the Cloudflare Worker environment:

- PEXELS_API_KEY
- UNSPLASH_ACCESS_KEY
- PIXABAY_API_KEY

The editor stores only the Worker URL in browser-local preferences (folio.stockMediaWorkerUrl). It never stores provider API keys in browser storage or project data.

Set ALLOWED_ORIGINS to the exact production FOLIO origin(s), plus the local development origin when needed. The Worker validates source media hosts before fetching and rejects unsupported MIME types, redirects to other hosts, and downloads above 18 MiB. Configure Cloudflare rate limiting for the Worker endpoint when deploying it publicly; CORS is a browser boundary, not authentication.

### Deploying the Worker

From the repository root:

```sh
cd workers/stock-media-proxy
npx wrangler deploy
npx wrangler secret put PEXELS_API_KEY
npx wrangler secret put UNSPLASH_ACCESS_KEY
npx wrangler secret put PIXABAY_API_KEY
```

Set ALLOWED_ORIGINS in wrangler.toml to a comma-separated list containing the exact FOLIO production origin (for example, https://studio.example.com) and any local development origin you use. Deploy again after changing this variable. Add Cloudflare rate limiting for /v1/search, /v1/import, and /v1/track-unsplash-download before exposing the Worker broadly. Do not put provider keys in Vite environment variables, frontend source, .env files bundled by Vite, or project data.

After deployment, copy the Worker base URL into the Stock Media panel in FOLIO. The URL is saved in that browser only; provider credentials remain Worker secrets.

### Local-first behavior

- Pexels/Pixabay imports are downloaded through the Worker and ingested into the existing content-addressed project asset store.
- Unsplash remains hotlinked using the API-provided image URL to respect its API guidelines.
- Commons can be linked directly when no Worker is configured, or downloaded locally through the Worker when one is available.
- Private/external HTTPS media URLs continue to work. If no provenance was provided, FOLIO explicitly labels them as unverified in the rights report.

No new runtime package is added to FOLIO's production dependency graph.

## License records in project and export files

### .flop container version 3

Project format remains v2. The ZIP container version is advanced from v2 to v3 and the parser continues to accept valid v2 archives.

A v3 .flop contains:

- project.json — canonical project AST and per-asset provenance;
- licenses/asset-licenses.json — machine-readable report;
- CREDITS.md — human-readable credits and rights notes;
- manifest.json — SHA-256 and byte-length records for the project, embedded assets, license report, and credits file.

The parser validates the license-report SHA-256 and verifies that its licensed asset IDs exactly match assets carrying provenance in project.json. It rejects missing, mismatched, or tampered report entries. Legacy container v2 archives remain importable without the new files.

### HTML/CSS and React deployment ZIPs

Both deploy-ready ZIP targets include:

- licenses/asset-licenses.json;
- CREDITS.md;
- licenses/credits.html.

Generated HTML pages link to the human-readable credits page whenever imported stock-media provenance or unverified external media URLs are present. The existing folio-integrity.json manifest covers these extra entries because they are added before final integrity generation.

### External media without evidence

Any external image/video asset URL or image/video background-fill URL without a provider provenance snapshot is listed under unverifiedExternalReferences. It is not described as royalty-free, public domain, or cleared for commercial use.

The report preserves the URL so the project owner can identify and resolve the source. It does not invent missing rights details or attribute a private URL to a stock provider.

## User workflow

1. Open an image or video fill in Inspector.
2. Open Project Assets, then choose Stock Media.
3. Search Wikimedia Commons directly, or select Pexels / Unsplash / Pixabay and configure the user's FOLIO Stock Media Worker URL.
4. Choose a result and import it. Unsplash tracking must succeed before the photo is attached.
5. FOLIO attaches the provider metadata snapshot to the imported asset.
6. Export .flop or the deploy ZIP. The license report and credits are generated from the same canonical asset metadata.

The existing direct external URL field remains available for personal/private sources. Stock import does not silently overwrite or relabel those user-provided URLs.

## Failure and safety rules

- Missing provider keys return a clear Worker error. Search results are never fabricated.
- A result lacking a license URL is rejected (Commons) or not normalized by the provider Worker.
- Unsplash import fails closed if the download-tracking call fails.
- Pixabay media is not stored as a permanent remote image URL.
- Media downloads are host-allowlisted, MIME-checked and size-bounded.
- A provenance snapshot is not treated as proof of model, property, trademark, privacy or publicity releases.
- If a license URL or provider guideline changes later, the project retains the import-time snapshot while preserving links for manual review.

## Verification

Automated regression coverage includes:

- HTTPS and provider-field validation for provenance;
- no API credential fields serialized into assets;
- machine-readable and human-readable credits generation;
- unverified external URL reporting;
- .flop v3 license report and credits inclusion;
- license-report integrity verification and legacy v2 archive compatibility;
- deployment ZIP report inclusion and generated HTML credits links.

Before publishing, owners should also manually test the deployed Worker with their own provider keys and review every imported license's exact reuse conditions.
