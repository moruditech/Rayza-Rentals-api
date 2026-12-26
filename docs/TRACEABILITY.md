# Traceability: Must requirements (Phase 5 input)

Tests are under `packages/*/src`. The web app was removed at the owner’s request: screen requirements are not met.

| Requirement         | Module or place               | Test                                               | Status                                    |
| ------------------- | ----------------------------- | -------------------------------------------------- | ----------------------------------------- |
| FR-T1, FR-T2        | listings                      | listings public.test                               | Tested                                    |
| FR-T3               | No web app                    | None                                               | Open: needs a front end                   |
| FR-T4, FR-S4        | analytics                     | analytics.test                                     | Tested                                    |
| FR-T5, FR-S3        | moderation                    | moderation.test                                    | Tested                                    |
| FR-L1, NFR-L2       | identity                      | registration.test, login.test                      | Tested                                    |
| FR-L2 to FR-L5      | listings                      | listings.test, transitions.test, review.test       | Tested                                    |
| FR-L6               | verification                  | verification.test                                  | Tested                                    |
| FR-L7, FR-S1, FR-S2 | availability, listings        | operations.test                                    | Tested                                    |
| FR-L10, NFR-S7      | identity                      | password-reset.test, registration.test             | Tested                                    |
| FR-L11              | identity                      | contact-admin.test, operations.test                | Tested                                    |
| FR-A1, FR-A2        | listings, verification        | review.test, verification.test                     | Tested                                    |
| FR-A3               | moderation, identity          | moderation.test, operations.test                   | Tested                                    |
| FR-A4               | audit                         | admin.test                                         | Tested                                    |
| FR-A5               | locations                     | locations.test                                     | Tested                                    |
| FR-A8, FR-A9        | identity                      | operations.test, admin-search.test                 | Tested                                    |
| FR-S5, NFR-S5       | media                         | media.test, listings.test                          | Tested                                    |
| FR-S6, FR-S9        | landlords, listings           | landlords.test, verification.test, operations.test | Tested                                    |
| FR-S7               | No web app                    | None                                               | Open: needs a front end                   |
| FR-S8               | listings, web                 | None: no such field exists                         | Inspect                                   |
| DR-1, DR-2          | listings, media               | listing-schemas.test, properties.test, media.test  | Tested                                    |
| DR-6                | identity                      | operations.test                                    | Tested                                    |
| NFR-S1              | platform/http, Cloudflare     | http.test (HSTS header)                            | Check HTTPS on the live site              |
| NFR-S2, NFR-S3      | identity                      | login.test, admin.test                             | Tested                                    |
| NFR-S4, NFR-L3      | verification                  | verification.test                                  | Tested                                    |
| NFR-S6              | shared                        | password.test                                      | Tested                                    |
| NFR-S8              | platform/crypto, repositories | field-cipher.test and ciphertext tests per module  | Tested                                    |
| NFR-L4              | landlords and all modules     | operations.test                                    | Tested                                    |
| NFR-L6              | No web app                    | None                                               | Open: needs a front end                   |
| NFR-P1              | web                           | public.test (API payload)                          | Tested                                    |
| NFR-P2              | No web app                    | None                                               | Open: needs a front end                   |
| NFR-U1              | No web app                    | None                                               | Open: needs a front end                   |
| NFR-A1              | hosting                       | None                                               | Open: set up an uptime monitor on /readyz |
| NFR-A2              | operations                    | None                                               | Open: backups deferred by the owner       |
| NFR-L1, NFR-L5      | Operator                      | None                                               | Open: registration and legal advice       |

## Also open from the milestone plan

- Encrypted export and restore scripts, and the restore test with decryption (deferred with backups).
- Error tracker (`ERROR_TRACKER_DSN`): no service chosen.
