# Run the sync server on your own computer

People who have the same bento document open see each other's changes through a
sync server. Normally that is the public one, `sync.bento.page`. This is the same
server as one file you start yourself. It needs no internet and no account.

## Start it

You need [Node](https://nodejs.org) 22.13 or newer, and the server file. Getting
those two needs the internet once. Running the server does not.

1. Get `bento-sync-server-v0.2.1.mjs` and put it in a folder of its own. If
   someone gave you the file, that is all. There is no download page for it yet, so
   otherwise make it yourself: see [Build the file](#build-the-file).
2. Open a terminal in that folder and type:

   ```sh
   node bento-sync-server-v0.2.1.mjs
   ```

3. Open <http://localhost:8787/>. The page says it is running.

Leave the window open while you work. Ctrl+C stops it. If it stops, documents
stay open and keep your changes, and send them when it is back.

The files named `start-…` do step 2 with a double-click. They need to sit beside
the server file:

- **Mac** (`.command`): the first time, macOS may refuse a file that came from
  the internet. Right-click it and choose Open.
- **Windows** (`.bat`): Windows may show a blue warning the first time. Choose
  More info, then Run anyway.
- **Linux** (`.sh`): some file managers open it as text. Choose "Run as a
  program", or use the command above.

Only the Linux one has been run by us so far.

## Use it with a document

A document remembers which server it uses, so an existing one keeps using the
public server until you change that:

1. On the server's page, under "Use this server with a document", choose the
   file and press **Make a copy**.
2. Work in the copy, and give other people copies of the copy.

The file you chose is not changed. Copies you gave out earlier still use the old
server, so their changes do not arrive here. A document with a password needs its
password removed first; you can put it back afterwards.

A document that has never been saved has no keys yet. Save it once, then choose
the saved file.

**Pictures when you change servers.** Large pictures are kept on the server beside
the document. When someone who has a picture opens their copy, the app puts it on
the new server if it is missing there, and the others get it within a few minutes.
Until such a person has opened theirs, others see an empty box. Files saved by
bento/slides 1.3.3 or older carry the older app, which does not do this: before you
change servers, have everyone open the document and save it, so that each copy holds
all the pictures.

## Let other people on your network use it

```sh
node bento-sync-server-v0.2.1.mjs --lan
```

It prints the address to use, such as `ws://192.168.1.20:8787`. Choose that one
when you make the copy. Your firewall may ask whether to allow Node; say yes for
private networks.

- **Keep the address the same.** It is written into the documents. If your
  computer gets a new number from the router, people cannot connect until it has
  the old one back or you make new copies. Most routers can reserve a number for a
  computer. On many networks the `….local` name also works and does not change.
- **Open documents as files**, from a folder. A bento opened from a web page
  (`https://…`) is held back: the browser asks for permission to reach your network,
  and the server refuses other websites unless you name them with
  `--allow-site https://that-site`.

## Options

| Option | What it does |
|---|---|
| `--lan` | Lets other computers on your network connect. Without it, only this computer can. |
| `--port 9000` | Uses another port. Documents remember it, so choose once. |
| `--data <folder>` | Keeps the data somewhere else. |
| `--allow-site <address>` | Lets documents opened from that website connect. |

## Your data

Everything is in the folder `bento-sync-data`, beside the server file. To back it up
or move it, stop the server and copy the whole folder.

Each file holds its own content, so deleting the folder does not change any file.
But a copy only holds what it had when it was saved. If someone added a picture
after you last saved yours, you get it from the server, or, once the server has
lost it, from the next person who opens a copy that has it (see **Pictures when you
change servers** above). The same goes for text.

After deleting the folder, save and reload every document that was open meanwhile, on
every computer. One saved by bento/slides 1.3.3, bento/dash 0.3.1 or older does not
notice that the server started afresh, and could miss what others change until it is
reloaded. Newer ones notice by themselves when they reconnect: they fetch what is there,
and put back what they have and the server lacks. A document over about 1 MB, large
pictures not counted, is too big to be put back in one piece; the app then says so, and
you give the others a saved copy.

The server also keeps the list of devices you removed from a document. Deleting the
folder forgets it, and so does putting back a backup from before the removal, or 30 days
in which nobody opens the document: a removed device that still has its copy can then
connect and edit again. Remove it again, or use **Reset access** in the Share menu and
give out new copies: that changes the document's keys, so it lasts.

A document that nobody opens for 30 days is forgotten by the server, as on the
public one, and its pictures with it. Opening a copy brings back what that copy
holds.

## What is safe, and what is not

- The server cannot read documents. They are encrypted before they are sent, and
  the keys are only in the files. It does see who connects, when, and how much they
  send.
- Anyone who has a copy of a document can open it, as with the public server.
- With `--lan`, anyone on the network can connect and take up space, but cannot
  open a document they have no copy of. There are limits on connections, speed,
  memory and disk use, most of them for each computer, so that one cannot quickly
  lock out the others. They are no protection from someone determined. A computer that asks for too much at once waits its turn; that
  also holds for all documents on it, and for several people behind one address.
  Several computers together can still slow everyone down. One computer can add 300 new documents an hour, and 2 GB of
  edits and pictures in 24 hours; past that its edits are refused, and nobody else's.
  The computer the server runs on has no such share when its documents use the
  `localhost` address. The limit slows someone down who means harm, and does not stop
  them: many computers, or one that keeps at it for days, can still fill the disk. The server
  remembers 20,000 in all; past that it takes no new ones, the ones it knows go on
  working, and its page says so. At 20 GB the server stores no more edits or pictures, large or small,
  and its page says that too; documents keep their changes and send them again when there
  is space. Do not use it on a network you do not trust, and do not open it to the
  internet: it has no `https` of its own.
- Other websites cannot use it. There is one gap: a document opened as a file looks
  the same to the server as a page that hides where it comes from. Such a page could
  take up space. It could not read or change your documents.

Tested with Chromium. Firefox and Safari have not been tried yet.

## Build the file

This needs the internet once, for the project and its build tool.

1. Download the project: on <https://github.com/johnloucaides/bento>, press **Code**,
   then **Download ZIP**, and unpack it.
2. Open a terminal in the unpacked folder, the one that contains `README.md`, and
   type:

   ```sh
   npm ci --prefix slides                # once, for the build tool
   node scripts/build-local-sync.mjs
   ```

3. The server file and the three `start-…` files are now in `server/local-sync/dist/`.
   Copy them to a folder of their own. Other people need only those, not the project.

The relay inside it is `server/sync-worker/src/worker.js`, unchanged. The code around
it is in `server/local-sync/src/`, and
`node scripts/test-local-sync.mjs` checks it.
