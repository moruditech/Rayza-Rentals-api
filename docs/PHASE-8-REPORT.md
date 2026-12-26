# Rayza Rentals: Phase 8 Report (M4 Public side and analytics)

## Status

Phase 8 is complete in code. `npm run check` passes: 740 tests (shared 71, web 122, server 547), lint, typecheck, format, boundaries, build and bundle budget. First page JavaScript is 77.9 KB of 120 KB and CSS 2.1 KB of 15 KB. Tested with Node 26.15.0 and a local MongoDB 8.3.18.

**Not yet verified:** the screens in a real browser or on a phone; the WhatsApp link preview on a real phone; the real size of the first results page with real photos; anything against Render, Atlas, R2, Cloudflare or Mailjet. These are the Phase 8 "done when" checks (first results page 500 KB or less, correct WhatsApp preview), so please check them once the app is deployed. What is proven here: the search response for 12 rooms is under 10 KB of JSON, the share tags are absolute and escaped, and the share image is 1200 by 630 and under 300 KB.

## Delivered

| Item                                                                                                                                                                                                                                              | Requirements                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Public search: one indexed query, newest first, 12 cards a page with a cursor, filters for area, rent range, room type, terms and Visited only. Only public rooms are returned: active, landlord at Documents checked or Visited, not past expiry | FR-T1, FR-T2, FR-T7, D-01, D-17                        |
| Room detail with decrypted display fields only. The landlord's numbers are never in the page or the API response                                                                                                                                  | FR-T3, FR-S4, D-24                                     |
| WhatsApp and Call: the link is fetched only on a tap, rate limited per visitor. WhatsApp uses the alternative number if there is one, Call the mobile number. The WhatsApp message names the room, area, rent and link                            | FR-T4, FR-S4, SDD 4.2                                  |
| Server-rendered `/rooms/:slug`: share tags in the head with absolute HTTPS addresses, the room embedded as JSON, a 404 page with `noindex`, a short error page while the database is down                                                         | FR-T6, SDD 8.2                                         |
| Share image: 1200 by 630 JPEG under 300 KB, made when a room is approved and replaced (old one deleted) on re-approval. Approval never fails because of it                                                                                        | FR-T6                                                  |
| Approval now sets the publish date (for ordering) and "availability confirmed" date                                                                                                                                                               | FR-T3, FR-S1                                           |
| Analytics module: view and contact routes, events with a daily pseudonymised visitor, buffered writes, 90-day TTL, landlord stats endpoint                                                                                                        | FR-L9, SM-4, DR-5, A-03                                |
| Contact Admin: public form and endpoint; request stored encrypted                                                                                                                                                                                 | D-02, FR-L11                                           |
| Public screens: search with filters and cards, room page with gallery, safety notice and fixed bottom bar, Safety guide, About, Contact Admin; footer links; views and contacts on the landlord dashboard                                         | FR-T1 to FR-T4, FR-S7, FR-L9, NFR-P1 to NFR-P3, NFR-U1 |

## Endpoints

`GET /api/listings`, `GET /api/listings/:slug`, `POST /api/listings/:slug/view`, `POST /api/listings/:slug/contact`, `GET /api/me/stats?days=1..90`, `POST /api/contact-admin`, `GET /rooms/:slug` (HTML).

## Files

Added: `modules/analytics/` (module, routes, service, event buffer, repository, visitor hash, tests), `listings/application/public-service.ts`, `wording.ts`, `listings/api/public.routes.ts`, `room-pages.ts`, `identity/application/contact-admin-service.ts`, `identity/api/contact-admin.routes.ts`, `identity/infra/contact-admin-repository.ts`, `shared/src/schemas/public.ts`, web `features/search/`, `features/listing/`, `features/safety/`, `lib/labels.ts`, `lib/page-source.ts`, tests for each.
Changed: `listing-repository.ts` (public reads, new fields, indexes), `review-service.ts`, `media` (share image), `app/modules.ts`, `app/module.ts` (shutdown hook), `app/server.ts`, `app/platform.ts`, `composition-root.ts`, `create-app.ts` (pages router), `identity/module.ts`, `routes.tsx`, `shell.tsx`, `ui.css`, dashboard, test helpers.

## Environment variables

None new. Share tags and WhatsApp links need `APP_URL`. Images and the share image need `ASSETS_URL` and the R2 settings. Without `APP_URL` the page still works but has no address tags.

## Decisions for you (Proposed values)

1. **Contact limit:** 30 reveals an hour per visitor address, shared between instances. Mobile networks share addresses among many people, so a lower figure could block real tenants. Views: 120 a minute per address, and each room counts at most 3 views an hour per visitor.
2. **Contact Admin limits:** 5 requests an hour per address, 3 a day per mobile number.
3. **Visitor pseudonym:** an HMAC with a key that changes every SAST day and is deleted after 2 days, so a visitor links across one day only.
4. **Landlord stats** are counted from the stored events (kept 90 days). The daily roll-up arrives in Phase 9; after that, older figures come from it.
5. **Event buffer** uses its own timer (30 seconds, and at shutdown), not the database-locked scheduler. A locked job would flush only one instance's memory during a deploy overlap. Events are statistics only, so the 5,000-event cap may drop the oldest if the database is down.
6. **Share image** is the cover photo cropped to 1200 by 630, with no text on it. Rent and area are in the preview title.
7. **Zod stays out of the first download:** `TERM_KEYS` moved to the enums file, and the Contact Admin page loads on demand.

## Known limits

- The report link and report dialogs on the room page are Phase 9.
- Dated visit photographs (SDD 5.1) are still not captured. Say if you want them.
- The Contact Admin queue and the administrator email change are Phase 9. Requests are stored now and wait there.
- The map view (FR-T8) is out of version 1.
- Search is by filters only, with no keywords (D-14).

## Next: Phase 9 (M5 Trust and freshness), proposed steps

1. Moderation: reports, unavailability flags and threshold, blocklist, reused-photo check, reports queue.
2. Availability: reminder job, confirmation page, expiry job, consistency job, daily stats roll-up.
3. Identity extras: Contact Admin queue, administrator email change, landlord suspend and reinstate, POPIA deletion by destroying keys.
4. Screens: report and flag dialogs, confirm page, admin queues, expiry banner.
