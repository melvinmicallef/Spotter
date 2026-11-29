# Changelog

All notable changes to Spotter are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases use
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.5.1] - 2026-11-29

### Fixed

- Confirm leaving Workout with browser Back and clear lingering exercise-card
  pointer highlights after closing a guide.
- Recover from an expired Cloudflare Access session by finishing queued local
  saves and navigating through the access proxy to sign in. Pending workout
  changes remain on the device and synchronize after login, including retries
  whose server acknowledgement was interrupted. Repeated authentication
  failures show a Sign in action instead of continuously redirecting.
- Render cached workouts without waiting for a slow server; bound API requests
  and offer safe retries after local storage fails, including failed finishes.
- Keep workout completion timestamps increasing despite rapid edits or clock
  changes, and mark workouts finished across Monday midnight in the new week.
- Validate new workout measurements and counts before saving; prevent two tabs
  from starting different active workouts on the same device.
- Preserve confirmed history edits for offline reloads, refresh newer server
  values, and lock history inputs while saving or disconnected.
- Validate synchronization acknowledgements before removing pending changes;
  update failure metadata atomically and reject permanent SQLite constraints
  without endlessly retrying them.
- Keep reference data available when optional image caching fails, serialize
  refreshes, and retain acknowledged catalogue/template changes when refresh
  fails afterward. Bound generated template-copy and image filenames.
- Keep Settings usable when optional preference storage is blocked, prevent
  overlapping poster drops, contain modal keyboard focus, and release timer
  audio resources when leaving a screen.
- Wait for pending local writes before activating PWA updates and reloading;
  verify actual activation and retain the open app when a local save fails.
- Return proper client errors for malformed JSON and missing assets, and keep
  generated browser traces out of lint checks. Make date-dependent browser
  checks deterministic.
- Update production Zod to `4.6.7` and body-parser to `2.4.0`, resolving
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) and
  [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828).
  Production packaging also handles fully hoisted workspace dependencies.

These fixes require no SQLite or IndexedDB migration and no data reset. Existing
stored records and pending synchronization remain intact.

### Upgrade notes

Upgrade the container image to `1.5.1`, keep `/data` and browser site data, and
reopen the PWA online to accept the update. Pending offline changes synchronize
after Cloudflare Access login when required. Upgrades crossing `1.2.0` still
apply its previously approved secondary-muscle cleanup.

### Known limitations

The deployment remains trusted and single-user; simultaneous editing on
different devices is unsupported. Live Google identity-provider handoff and
physical Android app-exit behavior require manual verification. Automated
coverage exercises proxy-expiry responses and the resulting navigation,
offline data retention, and synchronization recovery.

## [1.5.0] - 2026-11-19

### Changed

- Back now follows the app screen hierarchy: main tabs return to Workout,
  details and editors return to their parent screen, and open dialogs close
  first. Switching tabs no longer creates a chronological Back trail. Back
  at Workout is left to the phone/browser to exit or leave the app.
- Template exercise titles and pre-start workout cards now open the same full
  exercise guide used during a workout, including instructions, comments, muscles,
  and its existing × close button. Outside clicks and Escape also dismiss it.
- Suppress the browser’s blue tap highlight throughout the app, including
  exercise removal buttons. Buttons and links keep themed keyboard focus
  indicators without showing a pointer focus outline.
- Add space above the active workout’s Add exercise button.
- Toast messages dismiss automatically after ten seconds, with a fresh timer
  for each message, and are horizontally centered on phones in portrait view.
  The close button still dismisses them immediately.

### Upgrade notes

Upgrading from `1.4.0` preserves all data and adds no SQLite or IndexedDB
migration, API change, or dependency change. Keep `/data` and browser site data,
including pending offline synchronization. Reopen the PWA online and accept the
update. Back navigation changes only browser navigation state; it does not
cancel or finish an active workout. Installations crossing `1.2.0` still apply
its previously approved secondary-muscle cleanup; follow the operations guide.

### Known limitations

Actual app closing at Workout is controlled by the phone/browser. Browsers with
Navigation API support also replace an existing same-document tab trail; older
browsers may retain pre-update history before the new Workout root. Physical
Android system-exit behavior has not been verified on a device; browser Back,
phone-sized touch interaction, reloads, and offline recovery are covered.
The deployment remains trusted and single-user. Dependencies are unchanged;
the existing Zod and body-parser advisories remain listed under `1.3.0`.

## [1.4.0] - 2026-11-19

### Added

- Tap an exercise name in template details or the template editor to open an
  image-only demonstration modal, including animated GIFs. Close it with the
  close button, an outside click, or Escape. Exercise names suppress Android
  text selection and long-press menus while allowing normal touch scrolling.

### Changed

- Tapping the Spotter icon on the workout home screen resets the selected day
  to today while preserving any in-progress workout.
- Before starting a workout, scheduled exercises appear as unnumbered cards
  below the Start workout button, with target muscles beneath the name.
  Tap anywhere on a card to open its demonstration modal, including offline
  when the media is cached.

### Upgrade notes

Upgrading from `1.3.1` preserves all data and adds no SQLite or IndexedDB
migration. Keep `/data` and browser site data, including pending offline workout
synchronization. Reopen the PWA online to receive the updated interface.
Installations upgrading across `1.2.0` still apply its previously approved
secondary-muscle cleanup; see the existing upgrade and backup instructions.

### Known limitations

The deployment remains trusted and single-user. Dependency versions are
unchanged; the previously disclosed Zod and body-parser advisories remain
listed under `1.3.0`.

## [1.3.1] - 2026-10-24

### Fixed

- A successful reference refresh that finishes after the browser disconnects
  no longer restores an incorrect Online status or enables online-only edits.
  A deterministic browser regression test holds a response across disconnect
  and verifies both the completed refresh and the subsequent reconnect.

### Upgrade notes

This patch includes the History UI improvements listed under `1.3.0`. That tag
remains unchanged, but its failed offline browser test blocked image publication.
`1.3.1` is the corrective release. Upgrading from `1.2.0` adds no SQLite or
IndexedDB migration and preserves all data; retain `/data` and browser site data.
Dependency versions are unchanged; the Zod and body-parser advisories disclosed
below still apply.

## [1.3.0] - 2026-10-24

The tag exists, but container publication was blocked by an offline-status race
in browser validation. Its changes are included in `1.3.1`.

### Changed

- History summary cards show the exercise count instead of concatenated names.
- Strength and calisthenics history editors use compact horizontal set columns
  matching the workout screen, with in-grid Add set and removal controls.

### Fixed

- History card hover no longer brightens the exercise-count badge until its
  background disappears; View details provides the hover and keyboard-focus cue.
- Completed-workout headings and action buttons wrap on narrow screens to avoid
  horizontal page overflow.

### Upgrade notes

Upgrading from `1.2.0` preserves all data. This release adds no SQLite or
IndexedDB migration. Keep `/data` and browser site data, and reopen the PWA
online to receive the updated interface. Earlier installations still apply the
existing `1.2.0` secondary-muscle cleanup when crossing that version; see its
backup and rollback notes below.

### Known limitations

Dependency versions remain unchanged. `npm audit --omit=dev` reports two
high-severity advisories in the existing dependencies: Zod
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) and
body-parser [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828).
Use the documented trusted, single-user deployment model.

## [1.2.0] - 2026-10-23

### Changed

- Save and Create buttons show a spinner and stay disabled during submission;
  failed requests allow retry without losing the draft.
- Template duplication is an icon beside Edit and Delete, separate from Active.
- Exercise and stretching-poster upload controls are hidden while an image is
  present; remove the preview to choose a replacement.
- AI contributors must discuss breaking changes, migrations, and data deletion
  with the owner before implementing the affected work.
- Removing an exercise during a workout now requires confirmation, including
  offline; dismissing the dialog preserves its recorded sets and progress.
- Exercise pickers show full muscle paths. Template pickers keep Done in a
  sticky header; workout pickers close after one selection.
- Active workouts use mobile cancel/finish icons, separate exercise reordering
  from removal, and place sets beneath the header. Sets tables start compact,
  grow as sets are added, and scroll horizontally when space runs out.
- Active workouts hide reference links and the partial-strength-set message
  while preserving reference data and all validation rules.
- GIF list playback remains unchanged after evaluating viewport control; a
  reliable pause mechanism would need additional media handling without a
  demonstrated significant benefit.

### Removed

- Secondary muscle assignments and role selectors throughout the application.
  All exercise muscle assignments are now primary targets.

### Upgrade notes

For `1.2.0`, startup automatically applies SQLite migration
two to delete secondary muscle links and drop their role column. The PWA also
upgrades its cached exercise catalogue to remove secondary links, even offline.
Primary targets, exercises, templates, workout history, and pending workout
synchronization are kept. Back up `/data` before upgrading; deleted secondary
assignments can only be recovered from that backup. Older clients' secondary
assignments are ignored by the upgraded API.
Do not downgrade to `1.1.0` against the migrated database; restore a pre-upgrade
backup instead. Keep browser site data so unsynchronized workouts are retained.

### Known limitations

Dependencies are unchanged by owner decision. `npm audit --omit=dev` reports
the existing high-severity Zod 4.1.12 advisory
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
Continue to use the documented trusted, single-user deployment model.

## [1.1.0] - 2026-10-23

### Changed

- The runner artwork is used for the application and Android install icons,
  including the maskable icon.
- Swapping template days opens a dialog from a compact icon button, so the
  controls fit on portrait screens.
- Frontend, backend, and browser-test files are grouped by feature.

### Fixed

- The PWA manifest uses same-origin credentials so authenticated reverse
  proxies can serve it during Android installation.
- Form fields now disable autocomplete to suppress unrelated password,
  address, and payment suggestions in workout and catalogue entry.
- Muscles and Settings stay horizontally aligned with other pages when a
  desktop scrollbar appears. The page gradient is consistent across routes.
- Stretching posters display at their natural aspect ratio without black
  bands above or below the image on phones.
- Browser tests handle asynchronous catalogue deletion and concurrent PWA
  update notices during connection-status checks.

### Upgrade notes

Keep the mounted `/data` directory and browser site data when upgrading from
`1.0.0`; this release does not change the SQLite or IndexedDB schemas. Reopen
Spotter online to receive the updated PWA. If an Android home-screen shortcut
keeps the old icon, remove and recreate the shortcut.

## [1.0.0] - 2026-10-23

Spotter's first stable contract covers trusted, single-user deployments. The
offline workout workflow, API, and database model are now versioned as a stable
release. Authentication, multi-user support, export, and retention policies
remain outside this contract.

### Added

- Select any populated weekday from the active plan. Completed days stay marked
  for the local ISO week and can be repeated after confirmation; cancelling a
  workout leaves its day available.
- Optional weekday names and full-day swaps in the template editor, including
  targets and names.
- Online editing and deletion of completed workout history, with a fixed
  exercise roster, dedicated interval-history controls, and strength progress
  charts.
- Previous-set hints across templates, a filter for primary muscles in the
  exercise library, and planned duration beside interval workout controls.

### Changed

- Interval workouts prefill settings from the most recent completed execution
  of the same exercise and record actual work time when stages are skipped.
- SQLite starts from one canonical version-one schema. IndexedDB starts from a
  new `spotter-v2` database so old queued operations cannot sync into the
  reset server.

### Upgrade warning

**This release cannot open SQLite databases created by `0.1.0` or `0.2.0`.**
Before replacing an older container, stop it and remove its database file and
WAL sidecars. Clear Spotter's browser site data, including IndexedDB, and
remove media files linked only to the old database. This permanently discards
old workouts, templates, exercises, settings, and unsynchronized browser data.
See the [operations guide](docs/operations.md#upgrade) for the reset procedure.

## [0.2.0] - 2026-10-22

### Added

- Cardio duration and interval modes, with prep, work, rest, iterations,
  countdown and stage-transition beeps, and timer recovery after refresh.
- Reps-only calisthenics exercise type.
- Previous strength set values as placeholders that leave current sets empty.
- Per-exercise completion controls that collapse completed exercises while
  preserving their state locally and through synchronization.
- A shared stretching-poster setting, a Today shortcut, and device-local
  offline poster caching.
- Android PWA installation metadata and numeric input keyboards where suitable.

### Changed

- Strength and calisthenics workout entries use compact grids with controls to
  add or remove sets; workout effort notes are no longer part of the entry UI.
- The Compose example bind-mounts the host `./data` directory at `/data`.
- Playwright coverage includes current catalogue, template, typed-workout,
  Settings, stretching, PWA, and offline-recovery flows. The release workflow
  runs the browser suite before building and publishing the image.

### Fixed

- The add-set control retains its right border, and single-exercise counts use
  singular wording.
- Completed interval timers resume at their saved stage and countdown after a
  page refresh.

## [0.1.0] - 2026-10-22

- Initial published release with the offline-first workout PWA, exercise and
  template management, SQLite API, synchronization, and single-container
  deployment.

[Unreleased]: https://github.com/melvinmicallef/spotter/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/melvinmicallef/spotter/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/melvinmicallef/spotter/compare/v0.2.0...v1.0.0
[0.2.0]: https://github.com/melvinmicallef/spotter/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/melvinmicallef/spotter/releases/tag/v0.1.0
