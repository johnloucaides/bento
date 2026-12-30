# Changelog

All notable changes to **bento/dash**. The app version is baked into every
shell as `APP_VERSION` (from `dash/package.json`) and checked against the
signed release manifest; a shipped file updates itself through that channel.

The format (`bento/dash`, version `1`) is additive and stable — every version
below opens files from every earlier version, and unknown fields are preserved.
There is no server, so a break here would be permanent.

**0.3.1 is the first version of dash published by jlbento.** No version below has
been published on bento.page; the versions before 0.3.1 are tagged development
milestones.

## [Unreleased]

## [0.3.3] — 2026-12-30

- **Totals, pivots, dashboards and filters count formulas typed into cells.** A
  formula in a cell of a dataset showed its result, but everything that reads the
  whole column still used the number that was there before: the totals row, pivots,
  dashboard tiles, charts, filters, sorting, queries, joins, formula columns, print
  and the Excel file. They now use what the cell shows, and follow when the
  formula’s inputs change. A total typed into the column it totals, such
  as `=SUM(Amount)` under Amount, adds up the rest of the column. That row is
  still a row of your data, as in Excel: the totals row, pivots and charts count
  it too, so leave it out with a filter, or use the totals row instead. A formula that
  uses its own column row by row, such as `=Amount*2`, shows `#CYCLE!`.
- **Unticking one value in a pivot filter leaves out only that value.** The list
  shows the first 300 values of a column, and unticking one also dropped every
  value past them. The field now says "All but 1". Earlier versions of dash read
  the saved filter correctly and show it as "Custom". A filter saved by an earlier
  version keeps its meaning: if yours lost values this way, tick "(Select all)" or
  add the field again.
- **A value you ticked by searching stays in the filter** when you open the menu
  again and tick another.
- **Large workbooks can be saved with a password.** One of 40 MB froze the
  window for more than 4 seconds, and one of 200 MB closed it. The window now
  keeps working during the save, which needs far less memory. The files are the
  same as before, and older versions open them.

## [0.3.2] — 2026-12-24

- **You choose the sync server.** A new workbook no longer uses a server on its
  own: it connects to nothing until you enter the address of a server that you,
  or someone you trust, runs. Share now always shows which server is in use,
  and lets you set it, change it, go back, or use none. The old server stays
  in use until the new one has answered. A workbook that already has a server keeps it.
  After a change, everyone else must enter the new address or get a new copy.
- **Reset access and "Save as new workbook…" keep the server you chose.** Both
  used to return to the default one.
- **Changes saved while you were not live reach the others later.** dash did not
  keep the edit history in the file. If two people changed their copies, saved,
  closed them and then went live together, each saw "Live" and neither got the
  other's cells; the same after Stop sharing. A save now keeps the history,
  in a short form when it is long. If it is too large even so, dash says so when
  you save and when the file is opened again: edits you then make while not live
  can be replaced by the others' versions.
  Values in rows, columns and sheets you deleted are left out of it.
  A workbook saved by an earlier version has none for its older changes, so the
  server dialog asks you to send everyone a new copy.
- **Comments, dashboards, names, the story and the order of sheets reach
  everyone,** also someone who opens their copy later. Before, a reordered tab, a
  new name or a dashboard reached nobody or only the people connected. Two people
  who comment or reply at the same moment now both keep what they wrote, and
  undoing a comment no longer removes comments others added after it. Not sent:
  Document properties in About, and which chart panel is open.
- **Restored changes say when a move to another server was lost.** If the window
  closed before the workbook was saved, Restore brings your changes back, but the
  file still names the old server. dash now says so and lets you enter the new
  address again. It does not switch on its own.
- **The server dialog says when the same address is not enough.** That is so for
  a workbook that arrived without sharing keys, for example one made by a script. It
  also asks you to close other windows of the workbook first, because saving there
  would put the old server back. A view-only copy that has no server no longer
  says that it follows the live session.
- **A sheet you add or delete reaches everyone.** In a live session a new sheet
  reached only the people connected at that moment, and a deleted one nobody.
  Someone who opens their copy later now gets both.
- **"Start from scratch…" reaches everyone in a live session, and so does its
  undo.** The others kept the old sheet, with blank columns mixed in, and after
  an undo the copies stayed different.
- **Undoing your reply to a comment, or a Resolve, leaves what others wrote
  there.** It used to put the whole thread back as it was, without their replies.
- **A workbook made with "Save as new workbook…" can go live at once.** It said
  that it was live and connected to nothing until the file was opened again.
- **Security: another file can no longer choose this workbook's server.** Local
  files share one browser storage, and dash read a server address from it.
- **A file too large to open is never replaced by the sample.** A file whose
  document is over about 536 MB cannot be read by the browser. It used to open
  as the built-in sample with no message, and saving then offered the sample
  under the real file's name. Now it says the file is too large, opens nothing,
  and offers an untouched copy.
- **A save that could not be opened again is refused.** A document that has
  grown past that size is not written: the file on disk stays as it was, and a
  message says what to do.
- **"Save an untouched copy" gives back a file that works.** The copy offered
  when a workbook could not be opened held the message instead of the app.
- **A very large edit can be undone.** Deleting a wide column or a sheet of a
  very large workbook used to clear the undo history, that edit included, and
  the automatic save then wrote the file without the data. The latest step is
  now always kept, whatever its size.
- **CSV export writes what the sheet shows.** Formula columns were exported
  blank, and a cell holding a formula exported the old value under it. Both now
  write their results, and corrected cells write the correction.
- **A paste larger than the sheet adds the rows it needs,** in the same undo
  step. Rows a filter prevents it from adding, and columns that do not fit, are
  counted in a message. Before, they were dropped without a word. A paste of
  100,000 rows or more takes seconds; it used to freeze the tab, and could
  paste nothing.
- **Excel files keep text such as `_x000D_`.** It used to come back as a line
  break after an export and an import.
- **A placed table with a min or max total opens with any number of rows.**
  Past about 125,000 rows the workbook could not start.
- **A workbook that was open while its live session was made anew keeps up.**
  After the session expired, or the sync server's data was deleted, a copy that
  lost its connection for a moment could miss what others wrote meanwhile until
  it was opened again. It now notices, fetches everything, and puts back what the
  new session lacks and only this copy still has.
- **Many changes at once reach everyone.** Changes made while the connection was
  away, more than about 2 MB of them together, could be lost for everyone else when
  it came back, and so could the last of about 200 quick changes, such as holding
  undo. They now go out in parts, each one confirmed before the next.
- **You are told when live sharing could not send something:** a change or a workbook
  that is too large, a full session, or an edit to a row someone else just deleted.
  Before, dash said nothing.
- **Changes from others no longer go missing after a reconnect that was cut short.**
  When a connection broke in the middle of catching up, everything one person had
  written after that point could stay hidden in your copy until it was opened again
  or somebody else was there to send it.
- **Changes a full sync server refused are kept and sent again.** They stayed in
  your copy and never reached anyone else. The same goes for changes made offline
  in a saved copy: they now reach the server when you open it, also when nobody
  had edited since the last time.
- **A copy that reconnects no longer deletes what others wrote meanwhile.** A
  workbook that came back after a lost connection, or was opened from a saved
  copy, could store its own version on the sync server before it had read the
  newest changes, and the server then dropped those. Anyone who opened the
  workbook later did not see them.
- **An edit the sync server refused is sent until it is really stored.** It could be
  taken for stored when it was not, and be missing for others for good after you
  closed the file.
- **A reconnect sends only what the sync server lacks.** It used to send the
  whole session's changes again each time, which could fill the room.
- **Imported sheets reach the others.** A CSV or Excel file imported or dropped
  into a live workbook stayed in your copy only, and nothing said so. It is now
  shared like any other sheet, whatever its size, and you can undo it; importing
  also no longer empties undo.
- **Large changes no longer stop the ones after them.** A big paste, a big sheet
  or a big workbook that was changed offline was refused by the sync server, and
  everything you did afterwards stayed with you as well. They now go out in
  parts. A single cell that is too large even so stays in your copy, dash tells
  you, and your later changes still arrive.
- **A sheet that is still arriving says so.** A large import takes a while to
  reach the others. Until all of it is there, a line above the grid names the
  sheet and how many rows are missing, also in a copy saved then. Your Share
  button shows "Sending…", and closing the window asks first. People on an older
  version of dash do not see that line.
- **Changes made while the connection is gone arrive afterwards,** all of them
  and each once. A long offline stretch could lose the oldest ones, and a new
  person joining made everyone send everything again.

## [0.3.1] — 2026-12-20

The first jlbento release (docs/jlbento-releases.md). It holds everything under
0.3.0 below, which was never released on its own.

- **Updates come from jlbento.** A file checks jlbento's own site and accepts
  only a release signed with jlbento's key.

## [0.3.0] — not released on its own

The version that came out of watching somebody use 0.2.0.

- **Pivot tables have a field editor, and open like any sheet.** Click a
  pivot's tab and it shows where the grid was, with its fields in the
  properties panel: drag a column (or pick it) into Rows, Columns, Values or
  Filters, choose Sum, Average, Count, Min, Max, Median or Distinct for each
  value, tick which values a filter keeps, and switch subtotals, grand totals
  and (blank) groups. Values print in their column's format, so money stays
  £. The pivot tab used to say "open it from ＋ Pivot" and the Grand total
  column was cut off at the edge of a side panel.
- **Chart charts what you selected, and has an editor.** Select the columns
  first: the numbers become the series and the first text column the
  categories (it used to chart the first three numeric columns whatever was
  selected). Click the chart, or its Edit button, and the properties panel
  edits it: type, title, categories, how rows are summed, legend, and a series
  list with a colour each. The value axis wears the column's format (£, %).
  A line through categories with no order (Region) is drawn as bars and says
  why; "Draw a line anyway" draws it.
- **3D is off the toolbar.** It is a developer tool for now; a story step that
  already holds a 3D view still plays it.
- **The column filter lists values the way the column shows them** — £4,300,
  not 4300 — and a search for "4,300" finds it.
- **Typing into a spreadsheet cell reads what you meant, and sums add up.**
  `15%` is stored as 0.15 and shown as 15%; `$5`, `£1,234` and `€3,50` are
  numbers that keep their currency symbol; `(5)` is −5; `2026-03-04` and
  `Mar 4 2026` are dates. `3/4/2026` still stays as text, because it could be
  either day. Pasting text into a spreadsheet reads it the same way. Before,
  all of these were stored as text, and formulas then read the text `15%` as
  15: a SUM over 10, $5 and 15% said 30 instead of 15.15. Formulas now treat
  text as Excel does. A range in SUM, AVERAGE or COUNT skips text, arithmetic
  on text that is not a number gives #VALUE!, and `=10*15%` is 1.5. `SUM(1, 2, 3)`
  now adds every argument; it used to stop at the first one.
- **The formula bar shows what you typed.** A cell reading 100% shows `100%`,
  not `1`, and a currency cell shows `$300.50`.
- **A formula with a mistake in it is not entered.** `=A11+` used to go in and
  show #VALUE!. Now the cell stays open, the problem is shown under it, and Esc
  cancels. The formula bar does the same.
- **CSV export no longer lets a cell run as a formula.** Text starting with `=`, `+`, `-`, `@`, a tab or a return is written with a leading `'`, so opening the CSV in Excel or Sheets shows it as text.
- **Neutral title while sealed, matching the saved file's title.**
- **A sealed workbook deletes this browser's earlier plaintext recovery copy and version history of itself** on open; other workbooks' copies are untouched.

- **Password-protected workbooks open again.** The file showed its password
  prompt and then failed with "This file could not start" over it, because the
  file's loader took the prompt for an app that had not started. Dash now tells
  the loader it is waiting for a password, and the same for a file it cannot
  open.

- **Every field looks the same, in light and dark.** Text fields, selects,
  text areas and colour wells across dash share one look: the same border,
  fill, corners and height, and the same focus ring. It matches slides. Before,
  each panel and dialog styled its own fields, so they drifted apart. The
  formula bar, tab rename and story captions were boxless until hovered, and
  are now ordinary fields.

- **Save a copy keeps you on the original.** The copy is written and you go
  on editing the file you opened: ⌘S, the automatic save and the unsaved dot
  all stay with the original, and the message says so. Before, the copy quietly
  became the file you were editing.

- **A recovered copy that looks older than the file says so.** When the copy
  kept in this browser predates the file you opened, the banner warns you and
  makes "Keep the file" the default, with "Restore anyway" beside it. It is
  still offered, because two devices' clocks can disagree, and keeping the file
  does not delete the copy.

- **When crash recovery is off for a large workbook, dash tells you.** If the
  workbook is too large to keep a backup copy, a message says so once and asks
  you to save often, instead of the message about a browser that keeps no
  backups.

- **Portuguese.** dash's interface is available in Portuguese, the eighth
  language beside English, Japanese, Simplified and Traditional Chinese,
  Spanish, French, German and Italian. The translation rig now finds the
  languages from the catalogs on disk instead of a fixed list, so it can no
  longer report a set complete while a language it was never told about is
  missing strings. The type label in a column header now stops short of the
  column letter, which longer type names in Italian and Portuguese used to
  overlap.

- **Renaming a sheet renames it everywhere.** `=SUM(Pipeline!D1:D8)` names the
  sheet by name, and renaming the tab used to leave it pointing at a sheet that
  no longer existed — the starter workbook's own cross-sheet totals read
  `#REF!` after the first rename. Now every formula, column expression and
  defined name that named the sheet is respelled in the same edit, and one undo
  takes the name and the formulas back together.

- **Inserting or deleting rows moves the other sheets' references too.** A row
  added inside Pipeline now widens `Pipeline!D1:D8` on Scratch to `D1:D9`,
  exactly as it already moved Pipeline's own formulas; before, the range stayed
  put and the total quietly summed eight of nine deals. A reference to a deleted
  row becomes `#REF!` on every sheet, never the row that slid into its place.

- **Enter after a Tab run comes home.** Type Widget⇥12⇥4.50⏎ and the cursor
  lands on the next row's first column, not diagonally two columns over. The
  selection model already knew how; the editor's commit never asked it, and a
  document change mid-run forgot the run. A new rig drives the real editor.

- **A word in a number column is marked, not hidden.** A dataset column typed
  Number used to accept "hello" and say nothing; the total silently left it out
  and a formula reading it gave `#VALUE!`. The cell now wears the same ring a
  validation failure wears, with the reason on hover, and the column header
  counts it.

- **The formula bar follows a paste and a right-click.** Both moved the cursor
  without re-reading the cell, so the bar described the value from before.

- **Restoring unsaved changes or an old version keeps this workbook's own
  sharing room, keys and identity.** A restore brings back the CONTENT of a
  snapshot; the snapshot's copies of the docId, the room and its keys, and the
  read-only and template flags are now ignored, the same way slides' restore
  gate treats them. Snapshots share one browser store on file://, so any page
  opened there could have filed one under this workbook's id, and Restore
  would have moved the workbook into that page's room.
- **Stopping sharing or rotating its keys now marks the workbook unsaved.**
  Rotating the keys is how you cut off everyone you sent a copy to, and it only
  takes effect once the file holds the new keys. It used to change the workbook
  without lighting the unsaved dot, so closing the window threw the rotation
  away with no warning and no automatic save. Turning sharing back on after
  stopping it does the same.

- **A live-show audience copy no longer presents itself as an editor.** Its
  role was checked as "anything but reader", so it offered its show ticket to
  the relay as write access and appeared as an Editor to everyone else. Only a
  writer copy now does either.

- **An edit made while a save is writing is no longer marked saved.** Every
  save — ⌘S, the automatic save to the file, Save a copy, Save as new workbook
  and the in-place update — now goes through one queue that writes a snapshot
  and clears the unsaved dot only if nothing changed while it was writing.
  Before, the dot went out when the write finished, so a keystroke made in that
  second was missing from the file and nothing said so.

- **Dropping a workbook onto the window can no longer write the old one into
  it.** An automatic save that was mid-write when the file was dropped used to
  finish into the NEW file's handle. The swap now waits for it.

- **After "Update this file", this window stops saving to it.** The page is
  still the old version, and its next automatic save would have put the old
  version back. ⌘S now says to reload first.

- **Save a copy clears the unsaved dot** when the copy holds everything — it is
  the file you carry on working in — and a failed copy says so instead of
  failing silently.

- **Sheet tabs along the bottom**, where every spreadsheet has kept them since
  Excel 5. They were a list inside the left panel; that panel is gone, and the
  grid is about 200px wider at every window size. Drag to reorder — and because
  sheet order is part of the document, one undo puts a dragged tab back where it
  was rather than at the end.

- **The totals row is a control.** It used to display `SUM` and `AVG` while the
  only way to set one was a dropdown in the properties panel, one column at a
  time — a readout with no way in. Click the cell and choose. Making it
  reachable immediately surfaced two things nobody could see before: `count`
  was borrowing the column's money format and reading `count £8.00`, and a
  custom-formula total rendered as `[object Object]`.

- **Totals, the chart and the status bar now agree with the grid.** Filter a
  column and every one of them follows. Before this they disagreed: four rows
  worth £69,050 sat under a footer reading £97,050, beside a chart still drawing
  a bar for two of the rows the filter had removed. This is the same rule
  Excel's own tables use — a table's totals row is `SUBTOTAL`, which ignores
  hidden rows.

- **The chart stays with the sheet it was made from.** Switching sheets used to
  leave it painting the sheet you had left, and the next edit blanked it to an
  empty axis with no explanation. It now names its sheet and offers to follow.

- **Find** — ⌘F. The grid only ever holds about forty rows in the page at once,
  so the browser's own find reports values that are plainly in your file as not
  there. This one searches the file, scrolls to the match and selects it. It
  searches what the filter leaves showing, so it will never jump to a row you
  have hidden. Replace refuses computed columns and formulas, and counts every
  refusal out loud.

- **Saving tells you what happened.** Every outcome now says so — including the
  one that matters: on a browser without in-place file writing (Firefox,
  Safari, iOS) a save is a *download*, and the file you have open is left
  untouched. Same keystroke, completely different outcome, and previously
  nothing distinguished them. The first save of a new workbook also used to
  leave the unsaved dot lit after writing the file.

- **Formulas are written in a dialog**, not a browser prompt. Native prompts do
  not exist in embedded webviews, sandboxed frames, or a tab where you have
  blocked extra dialogs — the Formula button was simply dead in all of them. The
  replacement lists the columns you can name and checks the expression as you
  type.

- **Redo has a button.** The shortcut always worked; a mouse user who over-undid
  had no way back.

- **Eight interface languages** — English, 日本語, 简体中文, 繁體中文, Español,
  Français, Italiano, Deutsch. Numbers follow the language you pick, so a
  workbook formatted `#,##0.00` reads 1,234.50 in London and 1.234,50 in Berlin
  from the same bytes. The language never enters the file.

- **Opens in about a tenth of the time** — measured 952ms to 93ms on the starter
  workbook. And a file that did not finish downloading now says so, in a message
  that needs no JavaScript, because a truncated file cannot run any.

- **A crash no longer loses the work.** Recovery snapshots were being written
  and never read back. If this browser cannot keep a local backup at all — some
  private-browsing modes — it now says so rather than implying a safety net.

- **Read-only workbooks refuse writes.** An `.xlsx` import could previously add
  sheets to a workbook the format version had declared unwritable.

- Comment threads on cells that survive sorting and say so when their row is
  deleted; a validator that reports damage rather than refusing to open;
  drag-and-drop to open a file, which used to navigate away from your workbook
  and take unsaved edits with it; a `?` shortcut card generated from the key map
  itself; and ⇧Space selects the row, which had never worked.

- **Dark theme works the way it does in every other Bento app.** Dash was
  themed through a mechanism of its own — the only one of the four apps that
  was — and it meant a stylesheet shared across the suite could not have
  themed dash at all. The palette is unchanged, light and dark, value for
  value; the switch underneath it is now the shared one. An existing theme
  preference carries over. Controls (buttons, inputs, chips) take the shared
  10px radius rather than dash's 7px, so a button looks the same here as in
  slides, spaces and type.
- **A value too wide for its column can be read by hovering it.** Cells clip
  with an ellipsis, and until now the rest of the value was simply gone — the
  only way to recover it was to click the cell and read the formula bar, once
  per cell, down a column you were trying to scan. Hovering now shows the whole
  value.

  Only where it is actually needed: whether a cell clips depends on the
  rendered glyphs, the column width and the font the reader got, so it is
  measured on hover rather than guessed when the grid is drawn. A value that
  fits gets no tooltip, and dragging a column wider takes the tooltip away
  again.

- **The 3D view answers to the filter, says what it is showing, and no longer
  opens on a plot of one column against itself.** Three faults, and the third
  is the one that made the other two hard to see.

  Filtering the sheet changed the grid, the status bar, the footer and the 2D
  chart, and left the 3D plot drawing every row — filter the starter workbook
  to one region and three readouts said "3 of 8 rows, £50,750" beside a picture
  of all eight. It subscribes to view changes now, and reads the same vector the
  footer totals do, so the plot cannot describe a different population from the
  numbers beside it.

  Axis titles, the colour legend and the count of rows dropped for having no
  value existed, and were drawn only by the no-WebGL fallback — so the browser
  that could not render in 3D got the labelled picture and every ordinary
  browser got an unlabelled one. They are drawn over the plot now. The dropped
  count is the part that matters: values with no number are left out rather than
  plotted as zero, which is right, and until now nothing said so.

  And the default binding took the first three numeric columns, which on the
  starter workbook meant Value, Probability, and Weighted — a column defined as
  Value × Probability. The third axis was a function of the other two, so the
  cloud was a surface and told you nothing. A column with a formula is no longer
  used as an axis while a stored one is available; and where a sheet has only
  two independent measures, it opens as 3D bars over two categories instead,
  which is both true to the data and the view a spreadsheet cannot draw.

- **The top bar is laid out like slides' and spaces'.** Undo and redo sit
  beside the title, then the tools, then Share, Save, 🌐 and ?. Save is the
  dark primary button. The version number and the settings button left the
  bar: click the bento/dash mark for About, and Settings is in About.

- **Sharing has a Share button with a panel, as in spaces.** It shows your
  name, who is here, and three copies to send: a reading copy, an invite to
  edit, and a view-only copy that follows along live. Nothing connects until
  you press Go live, or send a live copy. The button says "Share", or "Live"
  while you are connected, at every window width. Before, one click on "Start
  live session" went live with no panel, and on a narrow window the control was
  an unlabelled dot. A workbook that was saved while shared now reconnects when
  it is opened, so an invite or view-only copy works for the person you send it
  to.

- **The Save ▾ menu is one line per item**, with an icon; the explanation is
  the tooltip. Version history, Copy document JSON and Replace from JSON moved
  here from About, and **Start from scratch…** replaces every sheet with one
  blank sheet (⌘Z brings the workbook back). "Save read-only copy…" is now
  "Save a reading copy…" in the Share panel.

- **🌐 changes the language at once**, without reopening the file.
  Portuguese is now offered in the list.

- **Comment is a button in the bar**, beside the other tools (⌘⌥M still
  works). Comments use the app's one accent colour instead of purple.

- **Phones get a bar that fits.** The bar measures itself and folds the tools
  under ＋ and the rest under ⋯, which holds About, Settings, the language,
  help, Share and the Save list. On the narrowest phones the bar scrolls, never
  the page. The properties panel opens from a Format button and has a close
  button, and a tap outside it closes it too.

- **A stored language setting can no longer stop a workbook opening.** The
  language choice is shared by every Bento file in the browser, and an odd value
  in it — including the `x-pseudo` translation-check language — made dash fail
  with "This file could not start". Numbers now fall back to the browser's own
  language, then English.

- **The properties panel shows only what applies to what you selected.** A Text,
  Date, Yes/No or Category column no longer shows a number format, a Total, or
  an empty Formula field with another column's expression as its placeholder;
  Formula appears on a formula column, Total on the number types.
- **One Number format control.** A cell used to show a format dropdown, a
  Pattern field and a "Shows as" box, and a dataset showed a cell Pattern and a
  column Format as well. Now there is one dropdown (General, Number, Currency,
  Percent, Date, Time, Text, Custom…) with a live sample under it. The pattern
  field appears only for Custom…. On a dataset, "Apply to" chooses this column
  or just these cells. Time is new: `2:30 pm` becomes `14:30`.
- **An unset colour shows as an empty well.** Text colour and Background used
  to show a grey or cream swatch when nothing was set, so an unformatted cell
  looked formatted. They are struck-through empty wells now.
- **Checkboxes in the panel are plain checkboxes**, not full-width boxes that
  looked like empty text fields.
- **A formula over money is money.** `Value * 2` on a £ column makes a Money
  column with the same £ format. A plain number column no longer prints `8600`
  beside `24,800`: without a pattern it does not group thousands (as Excel's
  General does not), and a `#,##0` pattern groups every value.

- **The formula dialog says what is wrong as you type.** `Value * 2 +` now says
  "Something has to follow “+”" and keeps Add off, as do a missing bracket, a
  stray `%`, an unknown function or a leading `=`. Below the field: the sheet's
  columns to click in, and every function with its arguments, narrowing to the
  name you are typing (↓ and Enter insert one). Editing the starter's Weighted
  formula no longer reports its columns as unknown.

- **Clicking a column header selects the column; it no longer sorts.**
  Shift-click extends the selection and ⌘-click (Ctrl-click) adds a column,
  on datasets and on spreadsheet column letters alike. Sorting is in the
  header's ▾ menu and the right-click menu. After a sort or filter, the
  selected cell stays on the same record instead of the same screen position.

- **Double-click a column name to rename it** right on the grid. Enter keeps
  the new name (one undo step), Escape leaves it as it was.

- **＋ Add a column asks for the type** as well as the name. The type label on
  each column header is larger (11px) and no longer crowds the column letter.

- **Copying shows what was copied.** ⌘C or ⌘X draws a moving dashed border
  around the range until you press Escape, make the next edit, or paste.

- **Click a cell to put it in a formula.** While typing a formula, after `=`,
  an operator, `(` or `,`, clicking a cell or pressing an arrow key inserts
  its address instead of finishing the edit. Shift-click, shift-arrow or a
  drag makes a range, shown highlighted on the grid. Clicking another sheet's
  tab inserts a reference to that sheet (`Pipeline!A1`), which the arrow keys
  then move. Enter finishes the formula. This works in spreadsheet cells and in
  a dataset's per-cell formulas, where a sorted view still refers to the right
  row.

- **Escape closes the Story panel.** A pivot is a sheet now, so Escape does
  not leave it — its tab strip does, as in Excel.

- **New sheets are called Sheet3, Sheet4…** (Hoja3, Tabelle3…), whichever kind
  you add, instead of "Spreadsheet".

- **The keyboard reaches the whole window.** Tab goes through the top bar, the
  grid, the panel and the sheet tabs, each with the same focus ring slides uses;
  Enter presses a focused button. Inside the grid Tab still moves cell to cell,
  and leaves the grid at the last column; F6 jumps between the areas. The kind
  word on a sheet tab is 11px, up from 9.5.

- **More of dash speaks your language:** the Total choices (Sum, Average…) and
  the footer's SUM/AVG, the 3D kind button and messages, and every
  note from importing or exporting an Excel or CSV file — rewritten to say what
  happened and what to do, in all eight languages.

- **Dates and times are values you can calculate with.** On a spreadsheet,
  `=A4+1` is the next day, `=B1-A1` is the days between two dates,
  `=DATE(2026,3,4)+1` works, and `=TEXT(A4, "dd mmm yyyy")` prints 04 Mar 2026;
  all four used to say #VALUE!. Typing `2026-03-04 14:30`, `9:05` or `2:30 PM`
  (or pasting them) stores a date and time or a time with its format, and the
  cell's number format offers **Date and time**. A cell can show a date in any
  Excel pattern (`d mmmm yyyy`, `h:mm AM/PM`), with month and day names in your
  language. New: TIME, TIMEVALUE, HOUR, MINUTE, SECOND, DATEDIF, NETWORKDAYS
  and WORKDAY; WEEKDAY takes Excel's second argument; MIN and MAX find the
  earliest and latest date; times and datetimes sort in order. `=NOW()` and
  `=TODAY()` show your local time — they showed the raw UTC instant, and a
  TODAY() that was a day out for half the world. EDATE now stops at the end of
  a shorter month (31 January + 1 month is 28 February, not 3 March). A
  dataset's dates with a time of day keep that time through an Excel export
  and re-import. A date is still saved as the readable text it always was, so
  older versions of dash open these files and show the same dates. `3/4/2026`
  is still kept as text rather than guessed.
- **Colours from a workbook draw only as colours.** A conditional format's
  colours (colour scales, data bars, a rule's fill and text colour) and a
  chart's series colours are checked before they are drawn: a value that is
  not a colour is left out (a data bar keeps its default colour, a dashboard
  series draws grey) instead of being written into the page as it was.
- **A workbook's own values reach the page only as values.** A column width
  that is not a number opens at the default width, a column id that could not
  sit in the page is renamed with its data, cells and totals moving with it,
  and row numbers that are not whole numbers are renumbered — the file still
  opens and no column is lost. A dashboard tile's position and a story step's
  caption are drawn the same way.

## [0.2.0] — 2026-08-03 (tagged, not published)

The first tagged version — a development milestone, never published. A workbook is one self-contained HTML file: the data, the grid,
the formulas and the charts, opening from `file://` with no backend.

- **One formula for a whole column.** A spreadsheet stores an expression per
  cell, so a 100,000-row model with twelve computed columns carries 1.2 million
  of them, each with range references that shift when you insert a row. Here it
  is twelve strings. `#REF!` and the shifted-VLOOKUP cannot happen, because
  there is no range to shift. About fifty functions, including `SUMIF`,
  `COUNTIF` and aggregates you can mix into a row expression —
  `Value / SUM(Value)` is a share-of-total column.

- **Errors stay visible.** A division by zero reads `#DIV/0!`, a circular
  reference reads `#CYCLE!`, and neither is quietly a zero — a total containing
  silent zeros is wrong and looks right.

- **Charts are bound to columns, never to a copy of the numbers.** Edit a cell
  and the chart moves; nothing in the file can disagree with the table beside
  it. A category with no data is drawn as a gap rather than as zero, because
  "we sold nothing" and "we do not know" are different claims.

- **Import the CSV somebody emailed you, and see what it decided.** Comma,
  semicolon or tab, quoted fields with commas and newlines inside them, a BOM,
  CRLF, ragged rows. Column types are inferred from the whole column and shown
  in the header, where one click changes them.

- **It refuses to guess a date order.** `03/04/2026` is 3 April or 4 March, and
  a column where every day is 12 or under cannot be decided from the data.
  Excel and every CSV library guess from your machine's locale, which moves
  dates by up to eleven months without saying so. This says so, imports the
  column as text, and waits for you.

- **The decimal comma is read per column, not per cell.** `1.234` is 1234 in
  Germany and 1.234 in Britain; deciding cell by cell reads half a column each
  way and the total is then wrong by a factor of a thousand.

- **Undo costs what the edit costs.** History is a log of typed inverses rather
  than copies of the workbook, so a ten-thousand-cell paste is one entry of ten
  thousand values. On a large sheet a snapshot costs 10 ms per keystroke; this
  costs bytes.

- **Sorting does not change your file.** It sorts a view, so clicking a column
  header leaves the document untouched and the file unmodified.

- **A file that cannot be read is never overwritten.** If the document block is
  damaged, or belongs to another Bento app, the workbook refuses to open,
  explains what it found, and offers the original bytes back — rather than
  showing an empty grid over your data and saving it.
