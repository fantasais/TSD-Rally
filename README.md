# TSD Rally 1.1.2

Android-first TSD rally PWA with GPS distance, TC/SFTC records and local photo/PDF speed-chart import. OCR runs on the device with Tesseract/WebAssembly. No API key or scan billing is required.

## Before the rally

Open the app online and wait for **OFFLINE READY**. The initial installation includes approximately 48 MiB of application, PDF and OCR resources. Run a sample import before leaving coverage. Updates are offered explicitly and are deferred while a run is armed or running.

Set the official start time, chart, scratch time and calibration, then ARM START or START NOW. Each run retains a copy of those settings; edits in Setup apply to the next run. A current or completed run must be archived/reset before another starts.

The odometer retains its cumulative GPS total through reloads and GPS retries. GPS becomes STALE after five seconds without a trusted fix. A gap longer than ten seconds starts a fresh coordinate baseline, preserves measured distance and displays a distance warning. Missing distance is not inferred as a straight line. At a trusted roadbook distance, use SET ODO to correct the odometer and clear that warning.

## Controls and records

- TC captures retain the original button-press time, odometer and deviation.
- Official-time correction can reconstruct the TC odometer from nearby GPS history. No interpolation is allowed through an explicit tracking discontinuity.
- A manual odometer correction on the latest TC also aligns the live odometer at that control. Applying the same correction twice does not apply the distance adjustment twice. Older control edits affect history only.
- An official restart overrides scratch for that TC. Fixed-time zones continue to distribute their prescribed time linearly across their distance; SFTC card time is floored to a whole second.
- END SESSION freezes the final distance, elapsed/ideal times and deviation. Completed controls are read-only.
- RESET RUN / NEW SESSION archives the current run first. If archiving fails, reset is blocked.
- Setup and Controls include EXPORT BACKUP (JSON), EXPORT CSV and SAVED RUNS. Backups can be restored when no run is active and open as completed records. Store an exported copy outside the browser: on-device records are specific to this browser and website origin.

Saved settings, session, GPS and archive data are checked when loaded. Existing V0.3 keys are retained and old sessions receive pinned settings/final snapshots on restoration. Invalid saved data is copied to a recovery key where space permits and a visible message is shown. Failed writes are reported while the current run remains available in memory for export.

## Chart import

Import a photograph or PDF, compare the result with VIEW ORIGINAL, correct errors and explicitly verify the rows before CONFIRM & LOAD. Recognition confidence is separate from human acknowledgement; editing one field does not verify the remaining fields.

Native TIME rows preserve prescribed durations exactly. Decimal minutes (`1.5 MINUTES`), `MM:SS` and textual minutes/seconds are supported. Identical duplicates may be removed; conflicting same-distance rows remain visible and must be resolved. Speed/duration warnings do not silently change organiser values.

PDF text extraction versus OCR is chosen per page, so mixed text/scanned documents are supported. An unreadable nonblank page stops the import rather than silently truncating the chart. Imports are limited to 20 MB and 40 PDF pages, image processing is bounded, engine jobs have timeouts, and CANCEL IMPORT releases the worker. Leaving Setup also cancels an unfinished import. Manual entry remains available.

## Development and verification

Use Node 22.12 or newer within Node 22.x (production declares `22.x`).

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run dev
```

`npm test` discovers every `tests/*.test.ts` file. Browser tests include real React StrictMode, simulated GPS, persistence, run protection, manual TC correction, actual PDF/OCR import and cancellation:

```sh
npx playwright install chromium
npm run test:e2e
npm run test:e2e:production
```

GitHub Actions runs unit/regression tests, production compilation and browser tests on Node 22. The dependency lockfile is committed. `npm run prepare:ocr` copies the locally installed OCR assets before development/build; dependency install scripts are not required.

After building, `npm run test:e2e:production` starts a preview server and runs the full suite, including service-worker installation, offline reload and offline PDF/photo import. CI runs both the development and production suites. Set `APP_TEST_URL` to test an existing deployment.

Deploy with the Vite preset, `npm run build`, output `dist`. Releases can be built directly from the existing V1.1 branch without merging or changing main.

## Road validation

Automated GPS tests use simulated fixes, not a measured road trial. Validate stationary drift, slow travel, turns, GPS loss/recovery, background/foreground behavior and odometer corrections on the target phone. The app cannot reconstruct road distance while the browser or GPS is suspended. Roadbook distance remains the master reference.

Stationary lock requires three consecutive credible moving fixes. Stopped, rejected or inconsistent fixes reset confirmation. Explicit imported DZ/FZ labels are retained; unidentified zones require a choice before loading. Legacy completed runs use a recorded end-distance where available and display uncertainty when the original result or settings cannot be verified. OFFLINE READY stays visible in Setup and is hidden during an active Rally once installation is complete; GPS and storage warnings remain visible.
