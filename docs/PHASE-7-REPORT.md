# Rayza Rentals: Phase 7 Report (M3 Verification and review)

## Status

Phase 7 is complete in code. `npm run check` passes: 663 tests (shared 71, web 100, server 492), lint, typecheck, format, boundaries, build and bundle budget (first page JavaScript 73.9 KB of 120 KB). Tested with Node 26.15.0 and a local MongoDB 8.3.18.

**Not yet verified:** the screens in a real browser or on a phone; PDF viewing under the response's security policy; anything against Render, Atlas, R2 or Mailjet. Phase 7's "done when" (an admin verifies a landlord and publishes a listing) is proven by the automated HTTP tests, but not by hand.

## Delivered

| Item                                                                                                                                                                         | Requirements                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Verification module: encrypted upload (each file sealed with the landlord's key, name encrypted, GPS removed from photos, type checked by content), visit request, decisions | FR-L6, FR-A2, NFR-S4, NFR-S5, D-24 |
| Single-use document link valid 5 minutes, only for the administrator who asked; decrypting stream with `Cache-Control: no-store`; every view audited                         | NFR-S4, Implementation Plan 8.6    |
| Document deletion job, daily 03:00 SAST. Files are due 29 days after a decision                                                                                              | NFR-L3                             |
| The stand-in documents check is replaced by `verification.hasSubmittedDocuments`, with tests that submit fails without documents                                             | SDD 6.2                            |
| Listing review: queue, approve (sets `active` and expiry), reject, request changes, all with audit and email                                                                 | FR-A1, FR-S1, D-01                 |
| Visit recorded per room, shown as Visited, cleared when the property changes                                                                                                 | D-16                               |
| Admin search by name (token index, decrypt and filter, 20 results), email and mobile; 30 a minute; audited without the search text                                           | FR-A9, D-26                        |
| System status and the "Email not configured" banner                                                                                                                          | Implementation Plan 5.5            |
| Landlord screen: verification. Admin screens: console shell, room queue, verification queue with document viewer, landlord search and history, system status, audit log      | FR-L6, FR-A1, FR-A2, FR-A4, FR-A9  |

## Endpoints

`GET/POST /api/me/verifications`, `POST /api/me/verifications/visit-request`, `GET /api/admin/verifications` (and `?landlord=`), `POST /api/admin/verifications/:id/decision`, `POST .../documents/:docId/link`, `GET .../documents/:docId?token=`, `GET /api/admin/listings/queue`, `POST /api/admin/listings/:id/decision`, `POST /api/admin/listings/:id/visit`, `GET /api/admin/landlords/search`, `GET /api/admin/landlords/:id`, `GET /api/admin/system/status`.

## Files

Added: `modules/verification/` (module, routes, service, repository, document checker, job, tests), `listings/application/review-service.ts`, `listings/api/admin.routes.ts`, `identity/api/admin-search.routes.ts`, `identity/application/listing-emails.ts`, `app/system-module.ts`, `shared/src/schemas/review.ts`, `test-support/admin.ts`, web: `landlord/verification-page.tsx`, `admin/` (layout, 5 pages, verification card), `lib/words.ts`, and tests for each.
Changed: `app/modules.ts`, `listing-repository.ts`, `listings/module.ts`, `listings/index.ts`, `identity/module.ts`, `user-repository.ts`, `deps.ts`, `notifications/domain/templates.ts`, `test-support` helpers, existing listing tests (they now record documents first), `routes.tsx`, dashboard and review step.

## Environment variables

None new. Document upload and viewing need `R2_*` (private bucket) and the encryption keys. Without them uploads return 503 and nothing else stops.

## Deviations from the documents (please confirm)

1. **Review emails go through an event.** Architecture says `listings` queues the approval email, but `listings` may not call `identity`, which alone holds the address. A new event `ListingReviewed` is handled by `identity`, which queues the email. The dependency table is unchanged.
2. **Share image not built.** Architecture asks for it at approval; the Development Plan places it in Phase 8. `shareImageUrl` stays empty until then.
3. **Visits are per room (D-16),** so recording one sets a flag on the room, not the landlord's tier. A recorded visit keeps the date and flag only. Dated visit photographs (SDD 5.1) are not captured. Say if you want them in Phase 8.
4. **Approving a landlord's documents sends no email.** No template is specified. The landlord sees the result on the verification page.
5. **Approval of a room is refused** if the landlord is not checked, the room has fewer than 3 photos, or the room changed after the administrator opened it.
6. **Proposed limits:** 4 files, 5 MB each, 10 uploads an hour per landlord, deletion due 29 days after a decision, "Request changes" returns the room to draft.

## Known limits

- A PDF is stored as received; only photographs are re-encoded.
- Documents of an undecided request are kept until it is decided.
- No admin screen yet for rooms that are not waiting for review (reports, suspension: Phase 9).
- `lastConfirmedAvailableAt` is still unset (Phase 9).

## Next: Phase 8 (M4 Public side and analytics), proposed steps

1. Public search and listing detail, public-only rule (D-01), visited filter.
2. Server-rendered `/rooms/:slug` with share tags and share image.
3. Analytics: view and contact routes, event buffer, landlord stats.
4. Public screens: search, detail, safety guide, about, Contact Admin form.
