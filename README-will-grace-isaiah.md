# SolutionExec Member Intelligence Platform

## Workstream documentation: Will, Grace, and Isaiah

This guide explains the database and backend work our team contributed, how the main features fit together, and where to find the code. It also points out work owned by the application-approval and self-service teams.

## What this work added

- Database rules that limit member information to the right people.
- Server-side authentication and role checks for protected API routes.
- A way for admins to accept or reject signed-in member access requests.
- Backend operations that preserve a member's previous jobs.
- An admin tool to find and review possible duplicate profiles, then merge them with confirmation.

## Database access and privacy

Supabase Auth verifies who signed in. The matching row in `profiles` supplies their trusted role and member link. The API and database do not treat an ID, role, or email supplied by the browser as proof of access.

Migration `038_auth_api_database_security.sql` adds row-level security (RLS) policies and guarded database functions. RLS is the database's row-by-row access control. It blocks anonymous reads of member data, lets admins manage the directory, and limits members to the record linked to their own profile. Safe profile functions return only approved fields and accept only approved edits. The migration also removes known temporary open policies and removes `TRUNCATE` permission from protected tables.

Migration `040_bootstrap_admin_profiles.sql` moves the existing admin roster into trusted profile roles for matching, email-confirmed Supabase accounts. It runs as a one-time setup; it is not an ongoing email allowlist. An email match by itself does not link an account to a member record.

The service-role key can bypass RLS, so it stays on the server. API routes must authenticate and check permissions before using the privileged client.

## API and infrastructure security

Protected Express requests send a Supabase access token in the `Authorization: Bearer` header. `backend/middleware/auth.js` verifies the token with Supabase, then loads the caller's role and member link from `profiles`. Missing or invalid tokens receive `401`; signed-in users without permission receive `403`.

The route setup in `backend/index.js` applies admin checks to management operations. Member-specific routes also check that a member is acting on the record linked to their own profile. Public forms and public event reads stay public where the existing workflow needs them.

Other protections include:

- An explicit website-origin allowlist for browser requests. CORS helps control which websites can call the API, but does not replace login or permission checks.
- A limit of 20 form submissions per IP per minute. The current counter is held in one server process, so it is not a shared limit across multiple server instances.
- A shared secret check on `/webhook/email`. The route fails closed until `EMAIL_WEBHOOK_SECRET` is configured.
- Generic API errors so database and provider details are not returned to callers.

Enrichment requests use the server-side FullEnrich API. A member can access only their own enrichment run; admins can use the management workflow. Results are shown for admin review before applying them. The profile staleness banner appears after 90 days. The optional Gmail monitor uses Gmail credentials and Anthropic to summarize matching email interactions, then sends results to the protected webhook.

The frontend helper `frontend/src/lib/authenticatedFetch.ts` sends the signed-in token to protected API routes. The Supabase client handles token refresh. The login flow offers Google's account chooser, and the profile-completion page can sign out and clear its saved form draft so someone can pick another account.

Server environment settings include `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `FULLENRICH_API_KEY`. If the optional Gmail monitor is enabled, it also needs `GMAIL_CREDENTIALS_B64`, `GMAIL_TOKEN_B64`, `MONITOR_EMAIL`, `ANTHROPIC_API_KEY`, and `EMAIL_WEBHOOK_SECRET`. Keep these values in server-side environment settings or a secret manager; never put them in frontend code or this README.

## Join Us applications and member access requests

These are two different signup paths:

- **Join Us application:** The public form is for someone applying to join. Migrations `041_application_approval_lifecycle.sql` and `042_application_lifecycle_fixes.sql` add pending, approved, and rejected states and prevent a new submission from creating a member record. The application-approval team owns these handlers and migrations. After approval, that flow links the verified applicant to a clear existing match or creates a member record. Ambiguous matches must be reviewed.
- **Member access request:** This is for someone who already signed in but does not have a linked member record. Migration `039_member_access_requests.sql` stores their request without granting access. Migration `045_member_access_request_decisions.sql` adds the admin's final accept/reject action. Accepting creates or safely reuses a member record and links the signed-in profile. Rejecting keeps the request and decision but does not grant access.

The admin page has **Accept and add member** and **Reject** actions. The database function derives the requester from the signed-in session; the browser cannot choose a member ID or set its own role. Completed requests disappear from the queue after 24 hours, but the request history stays stored. A contact record, event signup, or matching email does not grant portal access by itself.

## Employment history

Migration `043_employment_history_transitions.sql` and `backend/routes/employment.js` provide the shared backend used by the self-service forms. The forms themselves were built with the self-service team.

- `GET /members/:id/employment` returns the timeline, with the current job first.
- `POST /members/:id/employment/change` ends the old current job and adds a new one, preserving the old job in history.
- `POST /members/:id/employment/correct` edits the current job without creating a false history entry. If there is no current job, company and role are required to create one.

The database operation locks the member during an update and a unique index prevents more than one current job per member. The API checks that the caller is an admin or the member linked to that record. Job changes also notify admins with a `profile_updated` notification. See `docs/employment-history-api.md` for the API details.

## Duplicate review and merge

The site already had a duplicate check when a new member was being added. This work adds a separate admin tool for scanning existing member records, so older duplicates can be reviewed.

The scan normalizes data before comparing it. It lowercases email addresses, standardizes LinkedIn URL formatting, strips phone numbers down to digits, and removes accents and punctuation from names. It compares names using overlapping character pairs, which can tolerate small spelling differences.

Email or LinkedIn matches are the strongest signals. A phone match is included only when names are also similar (at least `0.72`). Name similarity alone is not enough: it must be at least `0.82` and have a shared company or role. Name-only and phone-only pairs are left out.

The displayed confidence is a fixed review tier, not a probability or a sum of evidence:

| Match evidence | Review score |
| --- | ---: |
| Email and LinkedIn both match | 99.5% |
| Email or LinkedIn matches | 96% |
| Phone and similar name | 84% |
| Similar name, shared company and role | 83% |
| Similar name, shared company or role | 79% |

Admins open **Duplicate Review** from the navigation to scan, compare profiles, choose which record to keep, select which profile supplies each field, and confirm a merge. The score only helps prioritize review; it never merges records automatically. Admins can also defer or dismiss candidates.

The merge runs in one database transaction, meaning all changes succeed together or are rolled back together. It moves eligible related records, keeps employment history, stores an audit record, and archives the merged profile so it no longer appears in normal searches or scans. If both profiles are linked to different login accounts, or a database constraint would be broken, the merge stops for manual review. A merge has no automatic undo, so test with synthetic records and follow the normal approval process before using it on production data. See `docs/duplicate-review.md` for details.

## Migrations and local setup

The local migration files also include:

- `0145_otr_applications_baseline.sql` and `0335_form_responses_baseline.sql`: minimal table definitions needed for a clean local migration replay; they are not the full definitions of the external forms.
- `0211_otr_applications_status_enum.sql`: changes the OTR application status to a database enum.
- `0221_speaker_application.sql`: a historical placeholder with no schema operation.
- `.gitignore`: ignores local Supabase branch state under `supabase/.branches/`.

These files help local setup but do not prove that a hosted database's schema or migration history matches the repository. The last preview migration output shared with the team showed remote timestamped migrations that were not present in the local migration folder. Recover and reconcile the exact SQL before pushing migrations; do not mark migrations reverted just to make the lists match. No hosted database changes are made by this documentation branch.

## Where to find things

- Database security and member privacy: `supabase/migrations/038_auth_api_database_security.sql` and `docs/security/database_access.md`
- Admin roster and member requests: `supabase/migrations/039_member_access_requests.sql`, `040_bootstrap_admin_profiles.sql`, and `045_member_access_request_decisions.sql`
- Employment history: `supabase/migrations/043_employment_history_transitions.sql`, `backend/routes/employment.js`, and `docs/employment-history-api.md`
- Duplicate scan and merge: `supabase/migrations/044_duplicate_review_pairs.sql`, `backend/utils/duplicateDetection.js`, `backend/routes/duplicateReview.js`, and `docs/duplicate-review.md`
- Shared API protection: `backend/index.js`, `backend/middleware/`, and `backend/routes/`
- Frontend authentication and API requests: `frontend/src/context/`, `frontend/src/lib/authenticatedFetch.ts`, and `frontend/src/api/`
- Database tests: `supabase/tests/`; backend tests: `backend/test/`; frontend tests: `frontend/src/test/`

Run database tests locally with `npx supabase start`, `npx supabase db reset`, and `npx supabase test db --local`. Run backend tests from `backend/` with `npm test`, and frontend tests from `frontend/` with `npm run test:run`. Use a local database or isolated test project, not production. A local test run does not confirm that a production migration is safe to apply.
