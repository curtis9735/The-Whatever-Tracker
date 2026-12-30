# 🗃️ The Whatever Tracker

A self-hosted tracker for anything: movies, TV, video games, board games, books, concerts, whiskey, wine, cheese, hot sauces, the cats you've met… You define the lists and their fields. Built to run on a Synology NAS behind a reverse proxy, and to work well on a phone.

## What it does

- **Lists for anything.** Movies, TV, games, board games, books, music, concerts, whiskey, or your own, with templates, custom fields and custom statuses.
- **One search bar.** Matches from your own lists and every connected source (TMDB, IGDB, BoardGameGeek, Open Library, last.fm, MusicBrainz, setlist.fm) at once, plus barcode scanning.
- **Items with history.** Dated logs with their own rating, notes, place, photos and whatever fields the list gives a log. An item's rating is the average of the ratings on your logs, and its description is text everyone on the list shares.
- **TV episode tracking**, **Watching now** check-ins, and **Plex auto check-in**.
- **Calendar** of upcoming episodes, movies and games, with a downloadable `.ics` file.
- **Journal** of everything you've logged, and a **Year in review**.
- **Concerts** with setlists from setlist.fm and a **Shows** view.
- **Listening history** from ListenBrainz (free), Plex music or last.fm, one log per album per day.
- **Household sharing**: share a list with per-list view or edit access, and give friends read-only share links.
- **Spreadsheet, Yamtrack, Letterboxd, Trakt, Goodreads and Netflix import**, and a JSON export.
- **Installable phone app**, with your own photos (resized and stripped of location data).
- **Nightly database backups.**
- **Security**: 12+ character passwords, sign-in lockout, and a hardened container.

Jump to: [Install](#install-synology--portainer) · [Updating](#updating) · [Backups](#backups) · [Security](#security) · [Metadata sources](#metadata-sources) · [Using it](#using-it) · [Development](#development) · [License](#license)

## Install (Synology + Portainer)

### 1. Prepare a folder on the NAS

In **File Station**, create `docker/whatever-tracker` on `volume1`. That's `/volume1/docker/whatever-tracker`, and it will hold the database, photos and backups.

Find your user and group IDs so the container writes files as you. SSH into the NAS and run:

```bash
id
```

You'll see something like `uid=1026(you) gid=100(users)`. Those are `PUID=1026` and `PGID=100`.

### 2. Create the stack in Portainer

1. **Stacks → Add stack**, name it `whatever-tracker`, and choose **Web editor**.
2. Paste in the contents of [`docker-compose.yml`](docker-compose.yml).
3. Under **Environment variables**, switch to **Advanced mode** and paste the variables from [`.env.example`](.env.example), filled in. At minimum you need `ORIGIN`, `PUID` and `PGID`. API keys can go here too, or you can add them later inside the app (see below). Set `TZ` to your own time zone too (uncomment it in the variables; for example `America/Chicago`). The app splits days at the server's local midnight, so `TZ` decides which day a log, and each imported play, lands on. Without `TZ` the server runs on UTC, which can push an evening's listening onto tomorrow.
4. Click **Deploy the stack**.
5. Open the container's **Logs**. You'll see a box with a **setup code**. You'll need it in a minute.

> **Trying it before the reverse proxy exists?** Temporarily set `ORIGIN=http://<nas-ip>:8765` and open that address. Switch `ORIGIN` to the HTTPS address once the proxy works, then redeploy. The camera and barcode scanner only work over HTTPS.

### 3. Point a reverse proxy at it

**Using DSM's built-in proxy:** go to **Control Panel → Login Portal → Advanced → Reverse Proxy → Create**.

|             | Protocol | Hostname                 | Port                      |
| ----------- | -------- | ------------------------ | ------------------------- |
| Source      | HTTPS    | `tracker.yourdomain.com` | 443                       |
| Destination | HTTP     | `localhost`              | `8765` (your `HOST_PORT`) |

Then give the hostname a certificate in **Control Panel → Security → Certificate** (Let's Encrypt works) and assign it under **Settings**.

**Using Nginx Proxy Manager, Traefik or Caddy instead:** forward `tracker.yourdomain.com` to `http://<nas-ip>:8765` with SSL enabled. Photo uploads can be up to 20 MB, so in NPM add `client_max_body_size 25m;` under **Advanced**.

`ORIGIN` must be exactly the address you type in the browser, for example `https://tracker.yourdomain.com` with no trailing slash. If it doesn't match, saving forms fails with "Cross-site POST requests are forbidden".

### 4. First sign-in

Open `https://tracker.yourdomain.com`. The app sends you to **/setup**. Enter the setup code from the logs and create your admin account. Then pick your starting lists. To add household members, open **Household** in the sidebar (or **Me → Household accounts** on a phone). Both are admin-only.

### Locked out?

If the only admin forgets their password, set `RECOVER_ADMIN=1` in the stack's environment variables and redeploy. (If your stack was created before v0.27.0, first add the line `RECOVER_ADMIN: ${RECOVER_ADMIN:-}` under `environment:` in the stack editor, as in `docker-compose.yml`.) The container log then prints a one-time recovery code. Open **/setup**, enter the code, an admin's username and a new password, then sign in. The code works once, expires after an hour, and is burned after 10 wrong attempts (restart to get a new one). It is never stored. Remove `RECOVER_ADMIN` from the stack afterwards. Only admin accounts can be recovered this way; an admin can reset everyone else on the Household page.

## Updating

GitHub builds a new `latest` image every time you push to `main`. To install it, go to Portainer → **Stacks → whatever-tracker → Editor**, tick **Re-pull image**, and click **Update the stack**. Database changes are applied automatically on startup. Each new version also gets a [release](../../releases) with notes on what changed, and an image tagged with its version number. To stay on a version, set the `TAG` variable in the stack to it (for example `TAG=0.17.6`) instead of `latest`.

The update that moved ratings and notes onto logs runs once on the first start: it first copies the database to `backups/tracker-before-ratings-YYYYMMDD.db` (the daily backup cleanup never deletes it), then puts each item's old overall rating and personal notes on that person's most recent log, or on a new log dated the day the item was added, and recomputes every rating from the logs.

## Backups

Everything lives in the data folder:

- `tracker.db`: the database.
- `uploads/`: your photos.
- `backups/`: automatic nightly snapshots of the database. They're consistent copies, safe to take while the app runs. The last 7 are kept; set `BACKUP_KEEP` in the stack's variables to keep more (the minimum is 1). Admins can see the snapshot list under **Me → Backups**.

Back up the whole folder with **Hyper Backup**. To restore, stop the stack, delete `tracker.db-wal` and `tracker.db-shm` if they exist, replace `tracker.db` with a snapshot (renamed to `tracker.db`), and start the stack again.

## Security

Every page, API call and photo needs a signed-in session. The only things that answer without one are the login page, the one-time setup page (which closes for good once the first account exists), a bare health check, the Plex webhook (`/api/plex/webhook/<secret>`, if you turn it on) and, if you turn them on, the read-only share links under `/s/` (see below).

- **Sessions:** random 192-bit tokens, stored only as hashes, in a cookie that is HttpOnly, Secure (over HTTPS) and SameSite=Lax. Logging out or changing your password ends them.
- **Passwords:** hashed with Argon2id.
- **Password guessing is limited two ways:**
  - per address: 20 failed sign-ins in 15 minutes;
  - per account: 10 in 15 minutes, from anywhere.

  A browser that has signed in to that account before isn't held back by the per-account limit, so someone guessing at your username can't lock you out. A wrong username takes as long as a wrong password, so usernames can't be discovered.

- **Other sites can't act for you:** form posts from another site are rejected, and so are form posts with no origin at all. Pages can't be framed by other sites, and a strict Content-Security-Policy limits what scripts can run.
- **Share links** (`/s/<secret>`): the long random address is the only secret, so anyone who has it sees that one list, read-only, with no sign-in. Turn the link off (or make a new one) in the list's settings and the old address stops working at once; links can also expire. A link that is off, expired or never existed gives the same "not found" page. Nothing else is reachable through it, and only the list's owner can manage it.
- **Plex webhook:** the secret address is the only protection, so keep it private. A new address replaces the old one at once.
- **Household members** only ever see their own lists and photos (plus lists shared with them). Account management and API keys are admin-only.

If your reverse proxy only forwards some paths, remember that `/s/` is what makes share links reachable from the internet (block it there if you never want that), and that `/api/plex` must stay reachable for Plex to deliver check-ins.

To keep it that way:

- **Use a long, unique password** for every account (a passphrase is easiest). New and changed passwords need at least 12 characters, and a short list of very common ones is refused. Repeated wrong guesses at an account lock it for longer each time (15 minutes, then 30, then an hour, and so on up to a day); an admin resetting the password lifts the lock.
- **With DSM's built-in reverse proxy, set `HOST_IP=127.0.0.1`** in the stack's environment variables. Port 8765 then only answers on the NAS itself, so every visitor goes through the proxy's HTTPS. Leave it unset only if your proxy runs on another machine or in another container. This matters beyond HTTPS: the per-address sign-in limit trusts the `X-Forwarded-For` header, which anyone who can reach port 8765 directly could fake.
- **Don't forward port 8765 on your router.** Only the proxy's HTTPS port (443) should be open to the internet.
- **Keep the container hardening.** `docker-compose.yml` runs the app with no extra privileges (`no-new-privileges`, all capabilities dropped) and a read-only filesystem; it only writes to `/data` and a temporary `/tmp`. If you copy the stack into Portainer by hand, keep the `security_opt`, `cap_drop`, `read_only`, `tmpfs` and `TMPDIR` lines from that file.
- **Keep the image updated** (see [Updating](#updating)).
- **Want no public exposure at all?** Skip the port forwarding and reach the tracker over a VPN instead, such as Tailscale or DSM's VPN Server.

## Metadata sources

Every source is optional. A source with no key is simply left out of search.

**Entering keys in the app (admins):** go to **Me → Online lookups**, click **Set up** (or **Change**) next to a source, paste the key and click **Save & test**. The app tries the key right away:

- If the source rejects it, nothing is saved.
- If the source can't be reached (an outage, say), the key is saved and you're told the test didn't finish.

Keys saved in the app take priority over the ones in the Portainer stack. **Remove saved key** switches back to the stack's value, or turns the source off if the stack has none. Saved keys live in the app's database on your NAS (so they're in its backups too). After saving, the app only ever shows the last 4 characters.

**Or in the Portainer stack:** set the variables below and update the stack. Household members who aren't admins can see which sources are connected, but can't view or change keys.

| Source            | Gives you                     | How to get access                                                                                                                                | Variables                                       |
| ----------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| TMDB              | Movies, TV shows, air dates   | Free account → [API settings](https://www.themoviedb.org/settings/api)                                                                           | `TMDB_API_KEY` (v3 key or v4 read token)        |
| IGDB              | Video games, release dates    | [Twitch developer console](https://dev.twitch.tv/console/apps) → register an app                                                                 | `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET`          |
| BoardGameGeek     | Board games                   | [Register an application](https://boardgamegeek.com/applications), then create a token. Approval is manual and can take a week or more           | `BGG_API_TOKEN`                                 |
| MusicBrainz       | Artists, albums (+ cover art) | No key needed, just contact info                                                                                                                 | `MUSICBRAINZ_CONTACT` (an email address or URL) |
| setlist.fm        | Concert setlists              | Free [API key](https://www.setlist.fm/settings/api)                                                                                              | `SETLISTFM_API_KEY`                             |
| last.fm           | Albums, artists, listening    | Needs a paid last.fm Pro account since December 2026 → [create an API account](https://www.last.fm/api/account/create). Only the API key is used | `LASTFM_API_KEY`                                |
| Open Library      | Books (+ covers), ISBN scans  | Always on, no key                                                                                                                                | none                                            |
| Open Food Facts   | Barcode lookups               | Always on, no key                                                                                                                                | none                                            |
| Wikimedia, Deezer | Artist photos                 | Always on, no key. Used when adding an artist                                                                                                    | none                                            |

Each list says what it holds under **List settings → Fill in details automatically** (Movies, TV shows, Concerts…). The search bar only asks sources that one of your lists uses. For example, TV results appear only if a list has **TV shows** ticked.

## Using it

### Finding your way

On a computer, the sidebar has **Home**, **Journal**, **Calendar**, **Year in review**, **Search**, **Add**, your lists, **Manage lists**, and at the bottom **Household** (admins only) and your name, which opens **Me** (your settings).

On a phone, the tab bar has **Home**, **Journal**, **Add**, **Lists** and **Me**, with search in the top bar. The Calendar is behind **Calendar** in **Coming up this week** on the home page, and Year in review is on the Journal page (and on the home page in December and January).

**Home** shows **Up next**, **Coming up this week**, favorites and recent activity. Up next starts with up to 8 things you've started (Watching, Reading, Playing…), most recently used first, each tagged with how long it's been; TV shows linked to TMDB say which episode is next. Shows you're caught up on stay away until a new episode airs, and anything untouched for 6 months drops off. Paused and Dropped items never show. Planned items (Wishlist, Want to see…) follow. "Used" means your newest log or dated episode, or else when you last changed the item. Active statuses that mean having something (Owned, Sealed, Open…) don't count as started; change that with the **Started** tick under each status in the list's settings. To keep a long wish list off the home page, untick **Show in Up next on the home page** in that list's settings. Its items stay in the list, and favorites from it still appear under Favorites.

### Install on your phone

On Android, open **Me** and tap **Install app**. On iPhone, open the site in Safari, tap **Share**, then **Add to Home Screen**. This needs the HTTPS address.

### Lists

**Manage lists** lets you rename lists, reorder them, pick an emoji and color, and open a list's settings. In **List settings** you can edit the statuses and their groups, choose what the list holds so details fill in automatically, and add, rename, reorder or remove fields. Fields can describe the item (distillery, vintage) or each log (tasting notes, who won), and can be text, number, date, pick-one, pick-several, yes/no or link. Changes are kept until you press **Save settings** in the bar pinned to the bottom of the screen, and the page warns you before you leave with unsaved changes.

- **Sorting:** a list sorts by **Recently logged** (the default), **Highest rated**, **Title A–Z** or **Date added**, plus **Most played** when the list has plays (albums you have listened to).
- **Default view:** under **Default view** in List settings, pick **Grid**, **List**, or **Shows** (concert lists only). It's per person, and you can still switch at the top of the list.
- **Ratings:** you rate a log, with a whole number from 1 to 10 (tap a number to rate, **Clear** to remove it). An item's rating is the average of the ratings on _your own_ logs of it, episode logs included, so two logs rated 1 and 10 make it 5.5/10. It shows one decimal only when it isn't a whole number (8/10, 5.5/10). There is nothing to rate on an item directly: its page shows the average, read-only ("5.5/10 · avg of 2"), and the edit form and Bulk edit have no rating. Each person's average is their own, so on a shared list you each get yours, and Compare uses them.
- **Description:** the text box on an item is its **Description**, shared with everyone who can see the item and editable by anyone who can edit it. Sources (TMDB, Open Library…) fill it when it is empty, and a refresh never replaces one you wrote yourself. There are no personal notes on an item: write them on a log.
- **Logs:** add one from the item's page, or with **Log it** in search (date, rating and notes). Each log has a date, a rating for that time, a place, notes, photos and the list's log fields. Logging something that was in a "planned" status (wishlist, to watch) moves it to the first "done" status automatically. **Price paid** is one of those fields: new Whiskey, Wine, Cheese, Hot Sauces and Concerts lists start with it, and any list can add, rename or remove it in its settings. What you paid is shown only to you (and on your own list's share link).
- **Photos:** take a picture with your phone's camera, upload one, or paste a link. Photos are resized and stripped of location data on the server. Links are copied to the NAS by default so they never break.

### Adding things

- **Search:** tap Search, press `/`, or press `Ctrl+K`. Library hits come first, then each source as its results arrive. Tap a result to preview it, pick the list, then choose what to do: **Check in** (movies and shows from TMDB: starts Watching now, with the season and episode for a show), **Log it** (date, rating and notes; for a show, an episode or none) or **Just add** (status and rating). Check in is preselected for movies and shows, Log it for everything else. Things already in your library open their page when tapped, and have a **+** button to check in or log without leaving search. The last row always offers "Create '<what you typed>' in…" for things no source knows about.
- **From a list:** in a list with a metadata source (TMDB for Movies and TV, IGDB, BoardGameGeek, Open Library, MusicBrainz), the **Add** form looks the name up as you type. Pick a match and it saves the poster and details along with your rating and photos. Anything added without a match can get one later with **Find details on …** on its page.
- **Something you've already done:** when you add an item with a finished status (Completed, Tasted, Seen, Played…), the form asks **When** (today by default) and saves that as the first entry in its history, with the rating and notes you typed. The form's **Rating** is only ever saved on a log: if you give a rating or a note without a date, the log is dated today. Adding it never changes the status you picked. Planned statuses (Planning, Wishlist, Want to see…) don't ask.
- **Barcode:** scan a bottle or a sauce. If you already have it, you jump straight to it. Otherwise Open Food Facts fills in the name and photo. Book barcodes (ISBN) are looked up on Open Library instead and open the Add form with the title, author and cover. Needs HTTPS.

### TV and Watching now

Shows linked to TMDB (added from search, or matched with **Find details on…**) are tracked episode by episode. Episode names and air dates come from TMDB, so you can only pick episodes that exist. If TMDB can't be reached, the page still loads and shows what you've watched, using TMDB's last answer when there is one.

- **Adding a show:** after picking the TMDB match, choose **Your progress**: **Haven't started**, **Watched some** (then pick the last season and episode you watched, by name), or **Caught up**. Everything up to that point is marked watched. Choosing progress moves a Planning show to Watching, and choosing Completed picks **Caught up** for you.
- **On the show's page:** a progress bar ("44 of 186 watched") and the **Next episode** with **Check in** (starts watching it now, see below) and **Mark watched**, which logs it for today right away. After either you get **Rate it** and **Undo**. **Other date, rating or notes** opens the full log form for that episode.
- **Seasons:** each season opens to its episodes, each with a check mark. Tap one to check it in **Today**, **When it aired**, on **Another date**, or **Don't remember** (marked watched, with no log). Tap a watched episode to see each time you watched it, remove one, or **Watch again**. **Mark season watched** does a whole season at once. With a date, the season becomes a single history entry ("Season 2 · 10 episodes"). **Unmark season** takes back the episodes marked without a date, and keeps check-ins that have a log.
- **Logs:** **Add log** on a show has a season and episode picker, set to the next episode, plus "No particular episode". A log's edit page can change its episode. Deleting a check-in's log un-watches that episode. The history, the Journal and Recent activity show "S2 E5 · Episode name".
- **Status:** checking in an episode moves a Planning show to Watching, and a Completed or Dropped show back to Watching. Checking in the last episode of a show that has ended marks it Completed. Setting a show to Completed offers to mark the episodes you haven't checked in.
- **Cards** show progress as "S3 E5" (the furthest episode watched). Specials appear on the show's page but don't count toward progress.

**Watching now:** **Check in** on a movie or a show's next episode, or from search, starts a live check-in.

- **While it runs:** the item becomes Watching and a timer runs for the movie's or episode's length from TMDB (about 2 h or 45 min when TMDB doesn't say). A bar above the bottom tabs (in the sidebar on a computer) shows the time left. Tap it for the full view with **Pause / Resume**, **Mark watched now** and **Cancel check-in**.
- **When the time is up:** the movie is marked Completed, or the episode watched, on its own, with a log for the day you checked in, even if the app is closed. You then get **Rate it** and **Undo**.
- **Good to know:** one check-in at a time; starting another asks whether to mark the running one watched or cancel it. Cancelling puts the status back. On a shared list, others see "Watching now · S2 E5 · 20 min left" on the item's **Others in your household** card.

**Plex auto check-in:** movies and episodes you play on Plex check in to Watching now by themselves. This needs a **Plex Pass** (Plex only sends webhooks with one) and a TMDB key. Songs you play count as listening too (see [Listening](#listening)); they need no key.

- **Setting up:** open **Me → Your Plex**, press **Turn on my webhook**, and copy the address. In Plex, go to **plex.tv → Account → Webhooks** (or **Settings → Webhooks**), add it, and save. Only one person in the household needs to do this. The address is a secret: anyone who has it can send check-ins. **Make a new address** replaces it (the old one stops working), and **Turn off** switches it off.
- **Who an event belongs to:** set **Your Plex username** (as Plex shows it, case doesn't matter) in each person's settings. Everyone else sets their username and picks that person under **Plays come in through** (the default is "My own webhook"). A play only goes to someone who chose the address it arrived at, so nobody can send plays into another member's account. If nobody has the event's Plex name and the address's owner has set no username, it is the owner's; otherwise it is ignored.
- **What happens:** it follows Plex. Play checks in (a movie, or the season and episode Plex is playing) and runs for the time left, from where Plex is. Pause and resume do the same here. Plex's "watched" (about 90%) marks it watched, as **Mark watched now** does. Stopping before then cancels the check-in, and playing again later starts a new one at the right time. If another check-in is running, one from Plex is cancelled, and one you made by hand is marked watched.
- **Titles you don't have:** a movie or show that isn't in any of your lists is added to your Movies / TV list (the one with the most items, or a new one from the template), with its cover and details from TMDB, as if you had added it from search. Titles are matched by their TMDB, IMDb or TVDB id, or by name.
- **Troubleshooting:** **Recent from Plex** lists the last ten events and what was done with each, for example "Ignored: Plex user "x" isn't linked to anyone". Nothing there means Plex isn't reaching the address: the tracker must be reachable from the Plex server, and the address uses the web address you opened the page at.

### Concerts

On a concert list, the item is the artist, and each show you attend is a log. Once setlist.fm is connected (**Me → Online lookups**), any list with **Concert setlists** ticked under **List settings → Fill in details automatically → Add to each log** gets the lookup. That option appears once the list has **Concerts** ticked, and the Concerts template has both. Artists are looked up on MusicBrainz, which is free and only needs an email address or URL as contact info, and on last.fm if you have a Pro key. Either one is enough, and you can also add an artist by hand.

- **Shows view:** the third button next to the grid and list views shows every show you went to, newest first and grouped by year, with the tour, venue, song count and your rating. Tap one to jump to that show on the artist. Search and the status, tag, favorite and rating filters still apply.
- **When adding the artist** (from search or the Add form): choose **Seen** and the date of the show. The show is saved right away, and if setlist.fm has it, the venue and full setlist come with it. On the rare day with more than one show, you're asked to pick yours.
- **If setlist.fm doesn't have it yet:** the show is still saved with its date, and gets a **Find the setlist** button. Setlists usually appear within a few days of a show. **Check for updates** under a setlist re-fetches it once fans have filled in more songs.
- **Who else played:** after you save a show, or with **Who else played?** on any show in the artist's history, you're offered the other acts setlist.fm lists at that venue that day. Tick the ones you saw and each is added as its own show, with the same date and place, and its setlist if there is one. Small openers are often added a few days later, or not at all.
- **On the artist's page:** the newest show's setlist is shown open, split into its sets and encores. **Add log** for another show offers the same lookup, searchable by date or year, city and venue. To attach or change the show on an existing log, use its edit page. Artists added by hand are looked up by name.
- **Artist photos:** artists added from search get a photo from Wikimedia Commons (via Wikidata), or from Deezer when Commons has none. If one is missing, open **About → Refresh details** on the artist's page.

### Journal and Year in review

**Journal** (sidebar, or **See all in Journal** under Recent activity on the home page) shows everything you've logged, newest first, grouped by day.

- **Dates:** pick a range (Today, This Week, Last 30 Days, This Year, Last 12 Months, All Time…) or set your own under **Custom Range**.
- **One list:** the list menu narrows it to, say, just concerts.
- **Stats:** how much you logged and on how many days, your busiest day of the week, and your current and longest streak.
- **Days you logged:** a calendar heatmap; click any day to see just that day.

**Year in review** tells the story of a year in one long page you can scroll and screenshot.

- **What's in it:** your numbers (things logged, active days, new items) and a month-by-month chart, then a section for every list with its top rated and most logged items, Watching (movies, episodes and about how many hours), Music (top albums, artists and tracks) and Highlights (longest streak, busiest day, new places and artists, your highest rated log).
- **Which years:** every year you have anything in; the current one is labelled "so far". Only your own activity counts, on lists you can still see, and a day of listening counts once.

**Calendar** shows upcoming releases for the shows, movies and games in your lists.

- **What's on it:** TV episode air dates and movie release dates come from TMDB; game release dates come from IGDB. Only items linked to those sources count (added from search, or matched with **Find details on…**), and anything marked Dropped is left out.
- **When dates are looked up:** about once a day, right after you add something, and whenever you press **Fetch new releases**.
- **Views:** a month grid, or a list by day. On a phone, tap a day to see its releases.
- **Lists:** hide a list's releases under **Lists**, or with **Show releases in the Calendar** in that list's settings.
- **Download:** saves the coming year as a calendar file (`.ics`) for Apple, Google or Outlook Calendar. It's a one-time download, not a live feed.

### Game nights (score pad)

On a board game's page, anyone who can see the list can press **Play**. One person keeps score on one phone.

- **Each for own** (a running score each), **Teams** (pick teams first, or shuffle them; one score per team) or **Co-op** (did you beat the game?). Highest score wins, unless you tick **Lowest score wins**. A game with no scores asks who won.
- Players are the people the list is shared with, plus guests by name. The next game starts with the same setup. A first game takes co-op or teams from BoardGameGeek, when it says so (items added before this may need their details refreshed).
- The game in progress is kept on the phone until it is saved, so closing the app or losing the connection doesn't lose it.
- A saved game appears once in **History**, with a **Household record** above it. Each household member who played gets their own log, to add a rating and notes to. Guests don't.
- Whoever saved it, anyone who played and the list's owner can change or delete it. A log with its own rating, notes, photos or fields is kept.
- Share links never show players' names or results.

### Sharing

**With your household:** open the list's settings. Under **Sharing**, choose **Can view** or **Can edit** next to anyone else with an account here, then press **Save settings**. An admin adds accounts under **Household accounts** (the **Household** link in the sidebar, or a button on **Me**).

- **What's shared:** the list's items, fields and photos.
- **What's personal:** each person keeps their own status, rating (the average of their own logs), favorites, logs and TV episodes. The description is the one thing everyone shares. You can both rate the same whiskey, and each of you gets your own "next episode".
- **Can edit:** add items, and change them for everyone (name, fields, tags, photos, details). Only the list's owner can delete an item someone else has tracked, or move it to another list.
- **Can view:** see the list and keep your own progress, without changing its items.
- **On an item's page**, **Others in your household** shows everyone else's status, rating and logs (with each log's notes and photos). The list's owner can tap **Use as cover** under any of those photos: the item gets its own copy, so the cover stays if the log is deleted.
- **Sealed scores** (off by default; the owner turns it on under **Sharing**, for everyone on the list): what someone else thought of an item is hidden from you until you've rated it too. Hidden: their rating (on the item and on each log), log notes, custom log fields and log photos, status and favorite. Still shown: that they've tried it, log dates, places, episodes, the number of logs, plays and "Watching now". On an item, **Show without rating** opens just that item, just for you. Turning the setting off, or rating, shows everything at once; share links are not affected.
- **Where shared lists appear:** after your own lists in the sidebar and under **Manage lists**, with the owner's name. Their address ends in `@owner` (`/c/whiskey@daniel`), since two people can each have a "whiskey" list.
- **On a list shared with you**, its settings page lets you turn its Up next and Calendar on or off for yourself, choose your default view, or **Leave list**. Only the owner can rename it, change its statuses or fields, import a spreadsheet into it, or delete it.
- **Stopping:** set someone back to **Not shared**, or they can leave. Their ratings and logs are kept, and come back if the list is shared again. Deleting the list deletes everyone's progress on it.
- **Journal, Recent activity, Up next and Favorites** show only your own logs and progress, shared lists included. The JSON export includes your progress on lists shared with you.

**With friends (share links):** **List settings → Share with a link** shows one list to friends who have no account, read-only.

- **What they see:** the list's items with covers, statuses and ratings, plus each item's page (with its description) with its history (dates, ratings, places, notes, log fields including your price paid, and setlists), custom fields and tags. Planned items (Wishlist, Want to see…) sit in their own section below. They see _your_ status, ratings and logs; other household members' progress and logs are never included, and imported listening is shown as a play count, not listed. Only the newest 50 logs of an item are shown.
- **The link:** **Create link**, then **Copy**. It is a long random address (`/s/…`) that only you, the list's owner, can create or change. **Make a new link** replaces it (the old one stops working at once), **Turn off** removes it, and **Expires** can end it in 7 or 30 days or after a date you pick. The settings page shows how many times it was opened and when last.
- **Good to know:** anyone with the link can see the list, its descriptions, log notes, places and what you paid, so only send it to people you trust. They can't change anything, the pages ask search engines not to list them, and the address isn't passed on to other sites.

### Listening

Bring in what you listen to. Each album becomes an item, and each day you played it a log in your Journal. Plays can come from three places, and you can use more than one: when two of them report the same track within two minutes, it counts once.

- **ListenBrainz (free, recommended):** records what you play on Spotify and needs no key. Make an account at [listenbrainz.org](https://listenbrainz.org), connect Spotify there under **Settings → Music services**, then open **Me → Your listening**, enter your ListenBrainz username and pick a list. Bring in only what you play from now on, or everything ListenBrainz has. New listens are read every hour. **Disconnect** keeps what was imported.
- **Plex and Plexamp:** songs count by themselves once your Plex webhook is on (see **Plex auto check-in** above). Plex reports a song when it is mostly played, so skipped ones don't count. The **Music plays** switch under **Me → Your Plex** turns this off.
- **last.fm:** since December 2026 last.fm only lets paid Pro accounts read plays through its API, so this needs a key from a Pro account. Anything imported earlier stays. The details below are about last.fm, but albums, logs, the Journal and deleting work the same for all three.

- **Getting a key (admins):** create an API account at [last.fm/api/account/create](https://www.last.fm/api/account/create) (any name and description, no callback URL), copy the API key (the shared secret isn't used), and paste it under **Me → Online lookups → last.fm**, or set `LASTFM_API_KEY` in the stack. Until then the page says an admin needs to add one.
- **Connecting:** open **Me → Your listening**, enter your last.fm username and pick the list to put albums in. Your profile's listening history has to be public (on last.fm: **Settings → Privacy**, untick **Hide recent listening**). Everyone in the household connects their own username, and only you ever see yours.
- **What's imported:** every album you've ever played, newest plays first, in the background. You can leave the page, and the progress bar picks up where it was after a restart.
  - **Albums:** each becomes an item in the chosen list, unless the list already has it (from MusicBrainz or typed by hand), in which case that item is used. Its cover is linked, not downloaded. It moves to the list's first "done" status (Listened) if it had none or was only planned. A status like Owned is left alone.
  - **Editions stay separate:** "OK Computer (Deluxe Edition)" and "OK Computer" are two albums, since last.fm keeps their plays apart too.
  - **Logs:** one per album per listening day ("11 tracks"), on the day in the server's time zone (see `TZ`). The item shows "Your plays: 143 · last played Mon, Oct 20", and on a shared list the **Others in your household** card shows each person's plays.
  - **Skipped:** plays with no album, and the track playing right now.
  - **Details:** once the import is done, genres, a short description and facts for each album fill in slowly in the background (about one album every 2 seconds).
  - **Tracks:** an album's page lists the tracks you've played, in the album's order, with how often and when you last played each (plays that aren't on the tracklist come under **Also played**). Each imported day opens to show that day's tracks. Only your own plays are shown, even on a shared list.
- **Sync now / hourly:** after the import, new plays are read every hour (or once a day if you prefer, under **Sync settings**). **Sync now** does it at once, but not while one is running and at most once a minute. Each sync looks back two days and, once a day, two weeks, so plays your phone submits late still land on the right day without doubling anything.
- **In the Journal:** by default each listening day is one row, "🎧 Listened to 7 albums · 84 tracks", with up to 4 covers, which opens that day's albums, and it counts as one entry in the stats, streak and heatmap. Pick **Grouped by day**, **Every album** or **Hidden** under **Me → Your listening → Sync settings**, or with the selector on the Journal page (it appears once you have imported listening). Recent activity on the home page leaves listening out.
- **Most played:** a list of albums can be sorted by **Most played** (your own plays).
- **Stop syncing:** forgets your username and keeps everything imported. Connecting again resumes without duplicates. **Delete all imported listening** covers all three sources: it removes the listening logs, gives back the statuses the import changed, and removes albums the import added that you haven't changed, then disconnects last.fm and ListenBrainz. An imported day you've added a rating, note, place, custom field, photo or anything else to is kept as an ordinary log, along with its album. Songs you play on Plex keep arriving while **Music plays** is on. Albums you already had stay.
- **Albums you delete stay deleted:** a later play doesn't bring them back. **Me → Your listening** shows how many there are, with a **Re-add them** button that restores them, with logs for every day you played them.
- **Albums from search:** a list with **Music** ticked looks albums up on MusicBrainz (free) and, with a Pro key, last.fm. Adding an album the list already has opens it.

### Importing and exporting

**Spreadsheet import:** to bring in a table you already keep (a whiskey spreadsheet, say), open the list and tap the upload icon beside the settings gear (or **Me → Import and export**, then pick the list). Select the cells in your spreadsheet **including the header row**, copy, and paste them in, or choose a CSV file. Only include the columns you want.

- **Each column is matched to where it goes**, guessed from its header: the name, the list's own fields (a "Cost" column fills a Price field), status, rating, description, notes, tags, a photo link, or **Skip**. A column the list has no field for can become a new field (text, number, date, yes/no or link). Change any guess in the dropdown above the column.
- **Ratings** like `2.5/5`, `8 out of 10`, `90%` or `★★★½` are converted to a whole number out of 10 (so `4.5/5` becomes 9). The rating is saved on a log, and so is the **Notes** column and any text after the rating (`4.5/5  Really smooth`): the log is the one the row's Date makes, or, with no date, one dated the day of the import. **Description** is the item's shared text. Importing the sheet again doesn't add the undated log a second time.
- **Status:** you say what each value means. By default a ✓ (or yes, x…) becomes the list's "done" status, like Tasted, Seen or Completed, and a blank cell becomes the first planned one, like Wishlist.
- **Dates:** add a Date column and each row gets a log on that date with the rating and notes, Where, and the list's log fields (nose, palate…) if you map them. A day that already has a log keeps it and only has its empty rating and notes filled in.
- **The preview** shows what every row will become, marks cells it couldn't use in red, and lets you untick rows. Nothing is saved until you press **Import**.
- **Safe to repeat:** items are matched by name (ignoring case and punctuation), so importing an updated sheet updates what's there instead of duplicating it. Empty cells never erase anything, a blank status cell never downgrades an item, and the same date is never logged twice.

**Yamtrack import:** in Yamtrack, export to CSV, then go to **Me → Import and export → Import from Yamtrack, Letterboxd, Trakt, Goodreads or Netflix** and pick Yamtrack. You see a preview before anything is saved, and re-importing the same file doesn't create duplicates. Seasons become logs, and episodes of TMDB shows are marked watched with the day you watched them. A score or note on an entry goes on that entry's log (dated by its end date, else its start date, or today when it has neither).

**Letterboxd import:** on letterboxd.com, go to **Settings → Data → Export your data** and upload the ZIP on the import page (loose `diary.csv`, `ratings.csv`, `watched.csv`, `watchlist.csv` and `reviews.csv` files work too). Movies only. Each film is found on TMDB by its title and year (a year off either way is accepted), so it needs a TMDB key; the preview lists films that were not found, and a checkbox adds those anyway as plain items without details. Diary entries become logs on the day you watched, with that entry's rating, a "Rewatch" note and its tags; reviews become the notes of the log they belong to; `ratings.csv` gives the rating (and its date, for a film with no diary entry); films you watched without a diary entry are marked Completed without a log; the watchlist becomes Planning (never for films you have watched).

**Trakt import:** on trakt.tv, go to **Settings → Data → Export** and upload the ZIP (or its JSON files). The files are recognised by what is in them, so it does not matter what they are called. Movies and episodes you watched come in with the day you watched them (episodes are marked watched on TMDB shows), ratings of movies and shows go on a log (dated by when you rated it, if the item has no watch), the watchlist becomes Planning, and your comments become the notes of a log. Titles are matched by the TMDB ids in the export; without a TMDB key nothing gets a poster and titles with no TMDB id cannot be found.

**Goodreads import:** on goodreads.com, go to **My Books → Import and export → Export Library** and upload the CSV (`goodreads_library_export.csv`, or a ZIP with it in). Each book is found on Open Library by ISBN-13, then ISBN-10, then title and author (no key needed, but it is polite and a little slow on a big library). The preview lists books that were not found, and a checkbox adds those anyway as plain items with the author under the title. The Exclusive Shelf decides the status: read becomes Read, currently-reading becomes Reading, to-read becomes Want to read, and a custom shelf counts as Read when it has a Date Read (shelves named did-not-finish or dnf become Did not finish) and Want to read otherwise. Your other shelves become tags. My Rating (1 to 5 stars) becomes your rating out of 10; Date Read becomes a log on that day (Goodreads only exports the last date, so a book you read twice gets one log); your review becomes that log's notes (a log dated today when there is no date, once), with private notes added below it; Paperback, Hardcover, Kindle/ebook and Audible bindings fill the Format field of a new item. Books you read with no Date Read are marked Read without a log. Importing again adds nothing twice.

**Netflix import:** on netflix.com, go to **Account**, pick your profile, open **Viewing activity** and choose **Download all** at the bottom, then upload the CSV on the import page. Netflix makes one file per profile, so upload your own. It needs a TMDB key, which is how each title is found. Movies become Completed, with a log for each day you watched. Episodes are marked watched on their day, and a show that is new or planned becomes Watching. Netflix doesn't say how much of something you watched, so the preview lists every title with a tick box, and you can set a start date to bring in only what you watched since then. Episode names that don't clearly match an episode on TMDB are listed and left out, so you can mark them on the show's page. A movie you already logged by hand within a day of Netflix's date isn't logged again. Limits: a remake with the same name may be matched to the wrong one, watching an episode again isn't added when it is already marked watched, and it isn't live (new viewing needs a new file).

**How the imports behave:** each person imports into their own lists, and can pick which of their Movies or TV lists (or a new one) each kind goes into. The preview shows how many titles were matched, how many logs, ratings and watchlist entries will be added, and how much is already imported; matching a big export runs in the background with a progress bar, and you can leave the page and come back. Importing the same export again skips what is already there: a status or log you already have is never replaced, a day is never logged twice (a log already on that day only gets its empty rating or notes filled in), and the item's rating is worked out again from its logs. ZIPs are read in memory (only `.csv` and `.json` entries, at most 100 MB unpacked).

**Export:** **Me → Import and export → Export as JSON** downloads your data, including your progress on lists shared with you.

## Development

You need Node.js 24 or newer.

```bash
npm install
```

```bash
npm run dev
```

The dev server keeps its data in `./data`. Watch its console for the setup code. To enable sources locally, put API keys in a `.env` file (see `.env.example`).

Other commands:

- `npm test`: unit tests (Vitest).
- `npm run check`: type check.
- `npm run build && ORIGIN=http://localhost:3000 node build`: run a production build locally.

Tech stack: SvelteKit 2, Svelte 5, Tailwind CSS 4 and SQLite (better-sqlite3 + Drizzle, FTS5 for search). Images are processed with sharp. The server is a single Node process in one container.

Project layout:

- `src/lib/server/providers/`: one file per metadata source, all using the same `Provider` interface.
- `src/lib/server/services/`: lists, items, logs, images, tags, episodes, releases, Plex, last.fm and ListenBrainz sync. Every query is scoped to the signed-in user.
- `src/lib/server/import/`: the importers: `sheet.ts` (spreadsheet and CSV), `yamtrack.ts`, and `letterboxd.ts` / `trakt.ts` / `goodreads.ts` / `netflix.ts`, which plug into the shared preview-and-apply code in `plan.ts`, `jobs.ts` (background matching) and `sources.ts` (the list of sources).
- `src/lib/components/SearchOverlay.svelte`: the universal search.
- `src/service-worker.ts`: what makes the app installable, plus a friendly page when the server can't be reached.
- `drizzle/`: database migrations, applied automatically at startup.

## License

Copyright (C) 2026 curtis9735

The Whatever Tracker is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; see the [GNU General Public License](LICENSE) for details.
