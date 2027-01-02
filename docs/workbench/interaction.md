# Workbench interaction contract · revision 2

Owner direction recorded on 27 December 2026. See [source ledger](references.md) and [visual inventory](brand.yaml).

## Context and decision

A developer checking progress beside a terminal needs to identify the current task, see its status and examine the evidence without losing the work surface. The narrower toolbar keeps utilities together and makes room for the active view. English and Brazilian Portuguese are available from the globe. The theme selector shows the active system, light, dark or contrast icon. Both retain accessible names. The Workbench, Downloads, Exchange and Gallery read the theme and language for this origin on startup. Only an explicit selection writes either setting. Other tabs reread the setting when browser storage changes. If storage is unavailable, the choice stays in the current tab. The approved symbol belongs in the VectorPlane trademark footer. Reusing the existing kit avoids an unrelated UI library or hosted font dependency.

## Behavior and boundaries

| Surface | Interaction | Acceptance |
| --- | --- | --- |
| Task room | Inline Three.js with a viewport-sized layout, optional Full screen, grid list and task details | The page fits the viewport. Controls, selection and camera remain usable while expanded. Escape and the exit button restore the workspace. |
| Grid list | Tasks use mission and task identity. A physical station represents one task from the last local snapshot. | Twelve per page. Motion reduction starts with the list. WebGL failure keeps the list available. |
| Missions | The mission name opens its next step, tasks and limits under the row. One mission at a time. | The button has `aria-expanded`. An action that removes its own button moves the focus to the page title. |
| Service state | One line under the title states degraded, stopping, stopped, no response or current again. | The state is announced once. The growing age stays outside the live region. |
| Records | Apply the query before slicing. Use Previous, Next and a numbered native selector above one page. | Narrowing filters returns to the first page, shrinking results clamps the cursor. Display the visible range and total for nonempty results. |
| Planning | Use the board or the list to edit a work item and request a transition. | The same journal and optimistic version checks govern each layout. Six per lane, twelve per ordinary list. The full filtered counts stay visible. |
| Menu | Five entries. Plan and Activity have two views with a switch beside the title. Every other page opens from the search. | `aria-current` marks the entry and the view. Earlier addresses open the new place. |
| Search, editors and review | Use a non-modal right drawer or a bottom sheet on narrow screens. Close with the close button or Escape. | Forms retain labels and explicit submission. A change to the relevant revision invalidates consent. |
| Actions | Review the exact mission, operation and sequence. One confirmation sends one request, and the review closes when it is sent. A planned mission uses the Maestro PLANNING state. | Cancel sends no action. The local service evaluates permission on every command. |
| Keyboard | `/` moves to the filter of the page. Ctrl+K or Cmd+K opens the search. | Neither one takes a key while you type. |
| Sharing | Disposable loopback only. Read active settings from the owner on return. Display a code with its guest identifier. | Keep secrets outside URLs, logs, screenshots and retained reports. Return to a room without exposing the original code. |
| Public pages | Downloads, gallery and public catalog remain available without project access. | No project inventory, embedded login data or automatic download. |
| Guest | Live repository owns the static invitation interface. | Explicit invitation and owner approval remain mandatory. The guest can only see authorized counts. |

The pagination hook is a shared presentation adapter. The task room observes browser fullscreen events. React composition keeps layout separate from authorization. The bounded server projection includes recent events. For earlier events use Replay and select the relevant cursor window. Counts in each table describe the available filtered snapshot. Pagination does not bypass owner permissions, open another workspace or request additional private records.

## Reproduction and limits

Use [the disposable setup guide](delivery.md). Run the separate sibling browser observers with a fresh evidence name. Use a fresh four-task observer project with at least one synthetic planning card for the layout campaign. The mission control campaign uses its own disposable target and the four read-only observation tasks. Browser automation must never point at a personal journal. Run the independent Live repository campaigns with an isolated local owner only.

The Control Center page was retired. Its command opens the Workbench. Restarting a service requires operator control. Runtime changes never restart a user's existing browser, install a background service or open a public port. Screen reader evaluation, zoom across platforms, branded source comparison, real touch devices, native installation and remote production security remain separate acceptance gates.

## Observed room activity

A station corresponds to a task. Its details identify the recorded owner, role, action and session. Several tasks can share the same observer. Native inventory, digest and timed waits are local tools. No presence data is inferred from a registered agent, provider or open editor.

The visible room requests a bounded snapshot two seconds after the previous response. A task can move only in a running mission with an active, matching session and unexpired Maestro writer lease. A timed wait has an additional cutoff at its scheduled end. A moving dial and a small head movement indicate observed activity. The dial has no percentage scale. Brief transitions can occur between snapshots. A failed refresh, six seconds without a fresh local snapshot, a hidden tab or reduced motion suspends animation. The last recorded task state can still be inspected. Local motion runs at most 20 frames per second while needed. Browser rendering does not create journal events or commands.

For a disposable demonstration, plan a native inventory followed by a bounded wait (up to 15000 ms) and a digest check. Open the room before starting the mission. Verify task details against the session record. Compare the final source digest against discovery. Keep the demonstration separate from actual development work.
