# Changelog

All notable changes to **bento/type**. The app version is baked into every
shell as `APP_VERSION` (from `type/package.json`) and checked against the
signed release manifest; a shipped file updates itself through that channel.

This file is per-app on purpose. The notes ride inside the **signed** update
manifest and are what someone reads while deciding whether to rewrite their
file — so an app must never describe another app's changes. The repository
root `CHANGELOG.md` is **bento/slides'**; nothing about bento/type belongs
there.

The format (`bento/type`, version `1`) is additive and stable — every version
below opens files from every earlier version, and unknown fields are preserved.
Versions follow `0.MINOR.PATCH` while pre-1.0.

## [Unreleased]

- **Large documents can be saved with a password.** One with 40 MB of pictures froze the
  window for more than 4 seconds, and one of 200 MB closed it. The window now
  keeps working during the save, which needs far less memory. The files are the
  same as before, and older versions open them.
- **What you type while the file is being saved is marked as not saved yet.** It was
  shown as saved, and closing the window gave no warning.
- **Replacing a word everywhere no longer makes the file 30 times larger.** A document
  keeps the history of its text, so that copies edited apart can be merged. In a
  file with much of it, that history now takes a little more space than the text,
  and the file opens much faster. An older version of bento/type opens such a file
  without the history of its texts. Do not go on writing in it there: when that
  copy is merged with others, only one version of each text you changed is kept,
  yours or theirs.

## [0.1.1] — 2026-12-24

The first signed release, still a preview. A copy downloaded from the preview
site before it (0.1.0) can now update itself.

- **You choose the sync server.** A new document connects to nothing until you
  enter the address of a server that you, or someone you trust, runs.
- **Large changes reach the others in a live session,** in parts when one
  message can't carry them.
- **A file too large to open is never replaced by the sample.** A file whose
  document is over about 536 MB cannot be read by the browser. It used to open
  as the built-in sample with no message, and saving then offered the sample
  under the real file's name. Now it says the file is too large, opens nothing,
  and offers an untouched copy.
- **A save that could not be opened again is refused.** A document that has
  grown past that size is not written: the file on disk stays as it was, and a
  message says what to do.
