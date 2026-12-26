# Backend amendments for the front ends

Date: 23 December 2026.

## Changed

### Configuration (breaking)

- `APP_URL` is replaced by `PUBLIC_SITE_URL`, `LANDLORD_APP_URL` and `ADMIN_APP_URL`. All three are core settings.
- New optional `TENANT_SERVER_SECRET`.
- CORS allows exactly these three origins. Only the dashboards may send cookies. The public origin cannot reach `/api/me`, `/api/admin` or `/api/auth`.
- State-changing browser requests to `/api/auth`, `/api/me` and `/api/admin` need the matching dashboard origin and the `X-Rayza-Request` header.
- Admin cookie is now `rayza_admin_sid`. The landlord cookie stays `rayza_sid`.
- `/rooms/:slug` is removed. The tenant site owns that route and its share tags.

### Public API

- Search: `sort`, `total`, `facets` (areas, room types, terms, visited, rent histogram, count without maximum rent), `inclusions` on cards.
- Room: `landmarks`, `approximateLocation`.
- New `GET /api/sitemap`.
- Search, room and sitemap responses are cached for 60 seconds.
- Every 429 now carries `Retry-After`.

### Values (breaking for stored data)

- Room types: `backroom` and `cottage` removed, `room_with_bathroom` added.
- Sharing: now `private_room`, `shared_with_1`, `shared_with_2_plus`.
- Added inclusion `own_entrance`, report reason `asked_to_pay_before_viewing`, blocklist type `photo_hash`.
- Email change `identityCheck`: `video_call`, `known_account_details` or `in_person`. `phone_call` is no longer accepted.
- `availableFrom` is optional.

Existing listings with removed values must be edited or deleted. No migration is included.

### Dashboards

- `DELETE /api/me` with `{"confirm":"DELETE"}`; `POST /api/me/password`.
- Visit requests accept `preferredDay`.
- Listing stats add `totalViews` and `totalContacts`. Admin stats add a 7-day `daily` series.
- Admin verifications add `tier`. Reports add `flagCount`, `flagThreshold`, `photoHash`. Blocklist adds `hashPreview`.

### Contract and staging

- `api-spec/openapi.json`, rebuilt with `npm run build && npm run spec`. Response shapes in `api-spec/build.mjs` are written by hand.
- `npm run seed-staging` creates test accounts.

## Not changed

- Password maximum stays 128. It already accepts the 64 the prototypes mention.
- Photo limit stays 6 MB. The landlord app shrinks photos before upload.

## Verification

Done: TypeScript compile with the packages available (no new errors apart from those caused by missing type packages), 20 logic checks on search, filter counts, CORS, CSRF, config and client IP, and a route-by-route comparison with the specification.

Not done: the Vitest suite, ESLint, dependency-cruiser, a real build, and any run against MongoDB. MongoDB, argon2, helmet, multer, Vitest and others were not installed, so route and database code was not type-checked against them. Run `npm ci && npm run check` with Node 26 before deploying.

## Known issue found, not fixed

`POST /api/me/verifications/visit-request` does not check that the listing belongs to the landlord.

## Later change: house rules and search counts (23 December 2026)

- `rules` is now a list of text (at most 10, each 1 to 100 characters), so the apps can show one bullet per rule.
- Rooms saved earlier with one piece of text are read as a list with that one entry.
- The API specification now describes the search counts and the rent histogram (8 bars of R300, the last open ended).
- Not run here: the test suite, ESLint and the build (packages cannot be installed).

## Tenant phase (front-end Phase 5)

1. **Flags no longer hide a room.** At `FLAG_THRESHOLD` open flags the room stays public and each
   active administrator gets one email (needs `ADMIN_APP_URL`; the room is in the reports queue either
   way). The administrator checks, then removes or suspends it, or uses `restore` to clear the flags.
   `restore` now also works on a room that is still public. The `listing_hidden` email is gone.
2. **Cache refresh.** After a successful landlord or admin change, and on every status change, the
   API calls `POST {PUBLIC_SITE_URL}/_internal/revalidate` with header `x-revalidate-secret`.
   New setting: `REVALIDATE_SECRET` (at least 16 characters, same value on the tenant site).
   It is best effort: if the site is down, its cache still expires within five minutes.
