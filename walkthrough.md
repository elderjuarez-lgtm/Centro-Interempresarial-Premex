# Security Summary

**Reviewed Files**: 22  
**Issues Resolved**: 7

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unauthenticated AI & Odoo API Routes | `server.ts`, `api/viaticos/extract-invoice.ts`, `api/clara/extract-invoice.ts`, `api/clara/probe.ts`, `api/odoo/expenses.ts` | 96, 102, 108, 152 | Server-side Gemini invoice extraction, corporate portal connectivity probes, and Odoo `hr.expense` REST/JSON-RPC endpoints accepted requests without verifying caller authentication. | High | Fixed | Added `requireVerifiedCaller` middleware in Express and `verifyCallerFirebaseAuth` in every serverless handler, rejecting missing or invalid Firebase ID tokens with HTTP 401/403 and attaching verified Bearer tokens across all client API services. |
| Missing Verified-Email Enforcement | `api/_lib/firebaseAuth.ts` | 81-88 | Backend Firebase token verification checked signature validity without verifying `email_verified === true`. | Medium | Fixed | Rejected unverified email tokens with HTTP 403 (`Tu correo de Google debe estar verificado para operar este servicio`). |
| Missing HTTP Security Headers & Fingerprinting | `server.ts`, `vercel.json` | 52-84 | Express exposed `X-Powered-By`, lacked `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` headers, and lacked clean malformed-JSON error handling. | Low | Fixed | Disabled `x-powered-by`, added standard security headers on Express and Vercel responses, and trapped oversized/malformed JSON payloads without stack traces. |
| Firestore Receipt Chunk Ceiling Mismatch | `firestore.rules` | 590-591, 694-695 | Security rules capped `chunkIndex` / `chunkCount` at `20` while client receipt stores split up to `36` chunks (~18 MB PDFs), silently blocking large receipt cloud persistence. | Medium | Fixed | Aligned `firestore.rules` to `chunkIndex <= 35` and `chunkCount <= 36`, validated with ESLint security rules and deployed cleanly. |
| Spreadsheet Object-Key & File-Size Risks | `src/utils/safeXlsx.ts`, `src/utils/excel.ts`, `src/utils/bankExcel.ts`, `src/utils/clara.ts`, `src/utils/activitiesBulkImport.ts`, `src/components/settings/SettingsModuleWorkspace.tsx` | 1-54 | Excel imports read uploaded workbooks directly without enforcing a file-size ceiling or stripping special object prototype keys (`__proto__`, `constructor`, `prototype`). Upstream `xlsx@0.18.5` also carries prototype/regex advisories with no newer npm patch on the public registry. | Medium | Fixed | Centralized all spreadsheet reads through `safeReadXlsxWorkbook` (25 MB size cap) and `safeSheetToJsonRows` (`sanitizeSpreadsheetRecord` strips forbidden keys before returning records). |
| Repeated Interactive OAuth Consent Prompts | `src/services/auth.ts`, `src/services/googleWorkspaceActivities.ts`, `src/services/googleSheets.ts`, `src/services/googleDriveClara.ts` | 244-420 | Reconnecting Google Workspace forced `prompt: 'consent'` / `'select_account consent'`, repeatedly prompting users for permissions and lacking transparent HTTP 401 retry. | Low | Fixed | Removed forced consent after initial approval, added `silent_hint` + `reauthenticateWithPopup` with single-flight deduplication and automatic HTTP 401 retry while keeping OAuth tokens strictly in RAM (never `localStorage`/`sessionStorage`). |
| Duplicate Auth Verification Logic | `api/facturas.ts` | 6, 693, 799 | Webhook handler maintained duplicate Firebase Admin initialization instead of sharing the hardened auth module. | Low | Fixed | Consolidated `api/facturas.ts` onto shared `verifyCallerFirebaseAuth` and `getHeaderValue` from `api/_lib/firebaseAuth.ts`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts`, `api/odoo/expenses.ts`, `api/facturas.ts`, `api/clara/n8n-ingest.ts` | Gemini, Odoo, and n8n credentials are read solely from server-side `process.env` and never bundled into client assets or UI. |
| Webhook Authentication | `api/facturas.ts`, `api/clara/n8n-ingest.ts` | Inbound machine webhooks validate shared secrets using timing-safe comparison (`crypto.timingSafeEqual`), while UI polling/deletion routes require verified Firebase ID tokens. |
| Database Access Control | `firestore.rules` | Every Firestore collection enforces signed-in verified email (`email_verified == true`), allowlisted corporate RBAC permissions, field type/length checks, and admin-only privilege escalation guards. |
| SSRF Protections | `api/clara/probe.ts`, `api/clara/dispatch-route.ts` | Outbound server probes restrict destinations to approved corporate hosts, and dispatch routes validate HTTPS targets against private/loopback IP ranges. |
| Dependency Audit | `package.json`, `bun.lock` | Read-only dependency audit identified transitive advisories inside build/Excel/gRPC subpackages and `xlsx@0.18.5`; runtime `xlsx` parsing is confined by size bounds and object sanitization, and private secrets remain isolated server-side. |

---

## PoC Verification

### Unauthenticated Access to Odoo Expense & Invoice AI Endpoints

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Caller Authentication Check |
| Impact | High |
| Affected File | `server.ts:96,102,108,152-160`, `api/odoo/expenses.ts:1390`, `api/viaticos/extract-invoice.ts:899`, `api/clara/extract-invoice.ts:521`, `api/clara/probe.ts:157`, `api/_lib/firebaseAuth.ts:50-101` |
| Test Scenario | `POST /api/odoo/expenses` or `POST /api/viaticos/extract-invoice` with JSON body and no `Authorization: Bearer <idToken>` header (or with an unverified email token). |

#### How It Was Fixed
Added `requireVerifiedCaller` Express middleware in `server.ts` and `verifyCallerFirebaseAuth` checks at the entry point of every serverless handler, requiring a valid Firebase Auth ID token with `email_verified === true`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated `POST /api/odoo/expenses` arrives at Express (`server.ts:158`) or Vercel handler (`api/odoo/expenses.ts:1388`) | Request enters auth guard before touching Odoo credentials |
| 2 | `verifyCallerFirebaseAuth` (`api/_lib/firebaseAuth.ts:53-88`) inspects `Authorization: Bearer <token>` and `decoded.email_verified` | Missing header returns `401`; unverified email returns `403` |
| 3 | Handler short-circuits JSON error response before `processOdooExpensesRequest` executes | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Neither Express nor serverless handlers execute Gemini OCR, portal probes, or Odoo ERP calls unless the caller presents a cryptographically verified Firebase ID token with a verified Google email address.

### Prototype-Key Pollution & Oversized Workbook Parsing in Excel Imports

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Spreadsheet Parsing |
| Impact | Medium |
| Affected File | `src/utils/safeXlsx.ts:9-53`, `src/components/settings/SettingsModuleWorkspace.tsx:1341-1348` |
| Test Scenario | Uploading an Excel workbook larger than 25 MB or containing crafted `__proto__`, `constructor`, or `prototype` header/sheet keys. |

#### How It Was Fixed
Routed every workbook read and row conversion in `src/utils/excel.ts`, `src/utils/bankExcel.ts`, `src/utils/clara.ts`, `src/utils/activitiesBulkImport.ts`, and `src/components/settings/SettingsModuleWorkspace.tsx` through `safeReadXlsxWorkbook` and `safeSheetToJsonRows`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Uploaded file buffer enters `safeReadXlsxWorkbook` (`src/utils/safeXlsx.ts:27-38`) | File sizes exceeding 25 MB throw immediately before SheetJS parses the archive |
| 2 | `wb.SheetNames` filters out forbidden keys (`src/utils/safeXlsx.ts:41-43`) | Polluting sheet names are discarded |
| 3 | `safeSheetToJsonRows` recursively runs `sanitizeSpreadsheetRecord` (`src/utils/safeXlsx.ts:9-22`) | `__proto__`, `constructor`, and `prototype` keys are stripped from every row object |

#### Conclusion
**Fix Verified** - Oversized Excel payloads and prototype-polluting property names are blocked and stripped across all import flows before reaching application state or Firestore persistence.
