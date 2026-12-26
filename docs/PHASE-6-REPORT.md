# Rayza Rentals: Phase 6 Report (17 December 2026)

## Status

The Phase 6 code is complete. `npm run check` passes: 605 tests (shared 71, web 84, server 450), lint, typecheck, format, boundaries, build and bundle budget (first page JavaScript 73.8 KB of 120 KB, CSS 1.7 KB of 15 KB). Tested with Node 26.15.0 and a local MongoDB 8.3.18.

**Not yet verified:** the "done when" target (a listing submitted from a phone in under 10 minutes, NFR-U2). The screens were tested in jsdom only, not in a real browser or on a phone, and not against Render, Atlas, R2 or Mailjet.

## Delivered

| Item                                                                                                                                                                       | Requirements                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Fixed: "Mark as rented" saved, then returned an error (invalid audit action name). The four status actions now log `listing.paused`, `resumed`, `marked_rented`, `renewed` | FR-L2, FR-A4                |
| Fixed 3 lint errors in existing tests                                                                                                                                      |                             |
| Landlord dashboard: status, review note, pause, resume, rented, renew, delete                                                                                              | FR-L2, FR-L5                |
| Five-step editor, saved at each step, photo manager with resizing before upload                                                                                            | FR-L3, FR-L4, FR-L8, NFR-U2 |
| `visited` flag and the displayed tier rule                                                                                                                                 | D-16                        |
| Seed script for Mpumalanga, Witbank and 18 areas                                                                                                                           | FR-A5, DR-3                 |
| HTTP tests for landlord status transitions and a decompression bomb                                                                                                        | NFR-S5                      |

## Files

Added: `scripts/seed.mjs`, `listings/__tests__/transitions.test.ts`, `web/src/features/landlord/rooms/` (9 files), `web/src/features/landlord/__tests__/rooms.test.tsx`.
Changed: `server/package.json`, `listings-service.ts`, `listing-repository.ts`, `listing-dto.ts`, `listings.test.ts`, `properties.test.ts`, `routes.tsx`, `bundle.ts`, `dashboard-page.tsx`.

## Environment variables

No new ones. The seed script needs `MONGODB_URI` (set `APP_URL` too to avoid a startup warning).

## To confirm (Proposed)

1. **Area list:** check it against local knowledge. No area centre coordinates are set, so a property without coordinates has no public map position yet.
2. **Editor steps:** Place, Room, Price and terms, Photos, Check and send. The design section that defines them was not available.
3. **No coordinate capture** in the editor. It can be added if you want it.
4. Room types, inclusions and sharing options remain Proposed, as before.

## Known limits

- The documents check on submit is still a stand-in that always passes. Phase 7 replaces it. **Do not go live before then.**
- `lastConfirmedAvailableAt` and `shareImageUrl` are set by later phases (availability and approval).
- Reloading the editor opens the step named in the address, otherwise step 1. Saved data is kept.
- Admin status transitions are tested in the domain only until their endpoints exist (Phase 7).

## Gaps in the supplied documents

- The handover report stops partway through section 7.3, so section 8 (known issues) and anything after it are missing.
- The Detailed Design ends at section 4.6.

## Next: Phase 7 (M3), proposed steps

1. Verification module: encrypted upload, visit request, decisions, single-use document link, deletion job; replace the stand-in check (FR-L6, FR-A2, NFR-S4, NFR-L3).
2. Listing review queue and three email templates (FR-A1, D-01).
3. Admin search and system status (FR-A9, D-26).
4. Admin and upload screens.
