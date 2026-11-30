# 14. Integration

**[◀ 13. UI](13-C-UI.md)** · [Roadmap index](../ROADMAP.md) · **[15. Polish and A11y ▶](15-POLISH-A11Y.md)**

| | |
|---|---|
| **Depends on** | Milestones below. 14.0 and 14.4 need M3; 14.1–14.3 need 14.0. Budget 1.75 h (A 0.55, B 0.8, C 0.4), Day 3 morning |
| **Delivers** | Merge order per milestone; shared E2E harness; E2E E1–E11 and E13 green; live smoke with real engines; precomputed sample results re-recorded where they match |
| **Read** | SPEC §7.2, §7.5, §7.7, §4.11.2, §10.2 (O1, T1) |
| **Covers** | SPEC-TEST-01..03, SPEC-SEC-02, SPEC-SNIP-07 (runtime), SPEC-DEMO-05, SPEC-PERF-01, SPEC-PERF-02, SPEC-PERF-06, PRD-M-01..10, PRD-M-12..14 |

## Milestones and merge order

Within a milestone, merge in the order listed; each lane rebases on `main` and runs `npm run check:fast` before its merge. Low-dependency work first, `app` last.

| Gate | When | Merge order | Gate check |
|---|---|---|---|
| **G0** | Day 1, +3.0 h | lane 0: 3.1–3.7 | [03](03-KERNEL-FREEZE.md) gate |
| **M1** | Day 1 end | B: 9.1–9.4, 8.1–8.2 → C: 13.1, 11.1–11.2, 12.1, 12.3 → A: 4.1, 5.1–5.5 (+ spike records) | `check:fast` green; sample assets committed; spike answers or fallbacks recorded |
| **M2** | Day 2 midday | B: 8.3–8.4, 9.5 → C: 11.3, 13.2–13.4 → A: 6.1–6.2, 7.1–7.2, 7.4 | e2e build boots; routes render; `loadSampleAssets` resolves; verified Contract snaps within 2 px |
| **M3** | Day 2 end | B: 10.1–10.4 → C: 12.2, 13.5–13.6 → A: 7.3 | `npm run check` green; sample acceptance (SPEC-TEST-03) green; Try the sample → Run → Findings on the e2e build; cut checkpoint ([18](18-CUT-LIST.md)) |
| **M4** | Day 3 midday | 14.0 → 14.4 → 14.1–14.3, 15.1–15.2 | E2E E1–E13 green in CI; live smoke recorded → release candidate |
| **M5** | Day 3 end | 15.3, 16.x | deployed, Remote Config published, README complete, video linked |

## Tasks

### 14.0 E2E harness · A · 0.15 h · needs M3
- [x] `tests/e2e/fixtures.ts`: e2e build + preview, `window.__CUI_FAKE__` scenarios of SPEC §7.2, network spy on `*.googleapis.com`, helpers to read `calls[]`. Other lanes import it, never edit it.

**Accept:** the 3.7 smoke spec runs through the fixture; spy records zero AI requests on it.

### 14.1 E1, E2, E3, E11 · A · 0.4 h · needs 14.0
- [x] E1 (2 clicks to Findings, both device scenarios), E2 (offline on-device extract + Run, 0 bytes), E3 (consent sheet, zero calls before Allow, Decline path), E11 (manifest, installability, offline second load ≤ 1 s) per SPEC §7.5.
- [x] E3 also on a sample Project: Extract with device `unavailable` opens the consent sheet (SPEC-DEMO-05); Decline shows the pre-computed extraction labelled.

**Accept:** specs green; titles cite PRD-M-13, PRD-M-04, PRD-M-06, PRD-H-05, PRD-M-12, SPEC-PERF-06.

### 14.2 E4, E5, E6, E7 · B · 0.4 h · needs 14.0
- [x] E4 Deep Analysis, E5 Re-verify "6 resolved, 1 remaining", E6 exports (copy and download), E7 snippet on `sample-site/flawed/` at 390 px, opened via `file://` or a `page.route` static serve (zero network requests, no form value or cookie in output, SPEC-SNIP-07 runtime).

**Accept:** specs green; PRD-F-06, PRD-F-07.2, PRD-F-09, PRD-F-13 cited.

### 14.3 E8, E9, E10, E13, export snapshots · C · 0.4 h · needs 14.0, 14.4
- [x] E8 inputs (picker, drop, paste, error copy, viewport suggestion and change), E9 projects persist and cascade delete, E10 settings (mode, revoke → asks again, clear data, download from click), E13 every `ErrorCode` copy.
- [x] Snapshot tests of `fixPrompt` and `reportMarkdown` on the sample flawed Run (SPEC §4.10.4), taken after the 14.4 re-record. Evidence: `tests/unit/demo/sample-acceptance.test.ts` (snapshots in `tests/unit/demo/__snapshots__/`); `APP_VERSION` is 1.0.1.

**Accept:** specs green; PRD-F-01, PRD-F-02, PRD-F-11, SPEC-UI-05, SPEC-EXP-01 cited.

### 14.4 Live smoke and precomputed re-record · B · 0.4 h · needs M3, 2.8
- [x] Demo machine, dev build with real Firebase: Try the sample → Extract contract (on-device) → Run → Deep Analysis (cloud). Record `inferenceSource` per call; both values observed. Both values observed on the hosted build on 2026-11-30 (see the hosted table below): `on-device` for Extract and the Judged check, `cloud` for Extract and Judged calls after consent.
- [x] Record (see the tables below): AI-vs-verified match count (PRD-M-14), extraction time (SPEC-PERF-02), deterministic Run stages (SPEC-PERF-01, PRD-M-08, VERIFY T1), network-off extract + Run (PRD-M-07, VERIFY O1), image add time (SPEC-PERF-03).
- [x] Re-record `extraction` and `deep` in `src/features/demo/sample/precomputed/` from this run. For `flawed`/`fixed` Judged items, replace the seed only when the live verdict matches PRD-M-01/02; otherwise keep the seed and note it in the README limits (SPEC §4.11.2). Rerun sample acceptance.
- [x] Manual defect 7 check: Judged result is Needs review on flawed, Resolved on fixed (PRD-M-01, PRD-M-02 manual part). Checked against the live log (2026-11-27): NOT met on-device. Gemma 4 judged R-07 (button colour plus arrow vs chevron) `pass`/`high` on the flawed capture, three times ("matches in colour and the presence of an arrow icon"), so the defect was missed. The sample's pre-computed path still gives Needs review on flawed and Resolved on fixed. Follow-up, not done: the judge prompt already requires per-attribute comparison; a stronger fix needs model-in-the-loop tuning.

### 14.4 results (live smoke, 2026-11-27, on-device Gemma 4, dev build)

| Metric | Result |
|---|---|
| Extraction (SPEC-PERF-02) | 84.4 s final pass (2 bands); 180.9 s on the first pass |
| AI vs verified (PRD-M-14) | Final pass: 12 proposed, 0 matched, 8 verified desktop items missed (the model boxes did not reach IoU 0.5 and its categories differed; the model picked mostly text/presence items). First pass: 9 proposed, 7 matched. |
| Deterministic Run (SPEC-PERF-01, PRD-M-08) | Measured 1 ms, Visual 157 ms, mobile Measured 1 ms; Judged R-07 9.6 s on-device; 0 B sent |
| Re-verify | 5 resolved, 1 remaining; Visual 1.6 s, Judged R-07 10.9 s |
| Network-off extract + Run (PRD-M-07, O1) | Works: extraction 136.5 s (18 proposals), Run 6 fail / 4 pass, 0 B sent |
| `inferenceSource` | `on-device` observed on the dev build. `cloud` was observed in the hosted smoke below. On the dev build the App Check exchange returned 403 to the automation-launched browser (see the hosted smoke) |
| Image add time (SPEC-PERF-03) | 0.13 to 0.17 s (hosted smoke below) |

### 14.4 hosted smoke (https://conformui.web.app, 2026-11-30)

Build `index-ktIYNfdt.js`. Two browsers: (a) Chrome with the Gemma 4 profile, launched by Playwright (`availability: available`); (b) a plain Chrome started from the command line with a fresh profile and attached over CDP (no automation flags), used for the cloud path.

| Check | Result |
|---|---|
| App Check, real Chrome (b) | `exchangeRecaptchaEnterpriseToken` 200 (3600 s token) on every run; reCAPTCHA site key in the bundle matches the registered key (`6Ldn0j…5r5o`), domain `conformui.web.app` loads the key's anchor with 200 |
| App Check, automation-launched Chrome (a) and Playwright `launch` with a fresh profile | 403 "App attestation failed" at page load (low reCAPTCHA score for an automated browser). The app then shows "Couldn't verify this app" and keeps the pre-computed result; the same build with the same key returns 200 in plain Chrome. This is the expected App Check behaviour for automated browsers |
| Cloud Extract (b), after consent | 200 from `gemini-3.5-flash-lite` (2 bands, 12 requirements, label "Cloud · Gemini", `inferenceSource` cloud); first-pass judge R-07 on cloud: `fail`/`high` (the chevron-vs-arrow defect is caught on cloud), 3 calls 200 |
| Deep Analysis (b), `gemini-3.8-flash` | The request passed App Check and reached the model: one run answered 500 "This model is currently experiencing high demand. Spikes in demand are usually temporary." (`INTERNAL`); two later runs saw no response within the 120 s cloud timeout and the app showed its retry message. No refined result was captured |
| Sample Extract on-device (a) | "AI extracted 15 requirements, On-device · Gemini Nano 4" in 112 s; 15 proposed, 0 matched the verified contract (IoU/category rule) |
| Run (a) | 6 fail, 4 pass; Measured 1 ms, Visual 190 ms, mobile Measured 1 ms, Judged R-07 10.8 s `on-device`; 0 B sent off the device |
| Copy fix prompt (a) | Clipboard holds a 3854-char prompt with the R-ids |
| Re-verify (a) | "Re-verify complete: 5 resolved, 1 remaining" in 13.8 s |
| Export (a) | `conformui-sample-landing-page-report-….md` downloaded |
| Image add time (SPEC-PERF-03) | 0.13 to 0.17 s for the 1440 x 1077 design PNG |
| Own project (live), create | "Smoke own project" created |
| Own project (live), Extract on-device | First pass: 13 requirements in 82 s (Contract v1 Active; 11 desktop, 2 mobile); second pass: 83 s, a different on-device set (13 checks in the Run). Real Requirements both times, on-device, not empty, no error |
| Own project (live), Run | Pass 1 (flawed capture plus pasted snapshot): 4 fail, 6 needs review, 1 pass, 2 not checked in 22 s (Judged R-11 21.6 s on-device, 0 B sent). Pass 2: 3 fail, 4 needs review, 3 pass, 3 not checked in 27 s |
| Own project (live), finding and Copy fix prompt | Finding opened; prompt copied (about 3.8 kB, R-ids present) |
| Own project (live), Re-verify | Pass 1: browser window was closed by the environment mid-step (not an app error). Pass 2 with `fixed-desktop.png` and no snapshot: "1 resolved, 6 remaining, 0 new, 2 regressed" in 72 s |
| Own project (live), Export | `conformui-smoke-own-project-report-….md` downloaded |
| Console | Only the 403 "Failed to load resource" lines from the automation-launched browser and one report-only `frame-ancestors` note raised by Google's own reCAPTCHA frame; no ConformUI CSP violation |

Re-recorded: `extraction.json` is the 12 real on-device proposals (final pass, regions snapped where the model box hit an element). Kept as seed: `deep.json` (no real cloud response) and `flawed.json`/`fixed.json` (live R-07 verdict `pass`/`high` does not match PRD-M-01). Box matching: the logs show model boxes off by about 5 % vertically and categories that differ from the contract; no defect in `readBox` was found, so nothing was changed.

**Fallback:** on-device not ready → record cloud results after consent (labelled Cloud), keep the seed for on-device-dependent fields, and list the gap in the README limits.
**Accept:** results table saved for the README (16.2); `npm run check` green after the re-record.

## Exit gate (M4)

- `npm run check` green in CI with E1–E11 and E13 (E12 in 15.1); network spy shows zero AI requests before consent in every spec (SPEC-SEC-02).
