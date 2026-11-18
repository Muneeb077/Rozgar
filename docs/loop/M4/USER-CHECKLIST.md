# M4 check: the real session, from the `.dmg`

This is the one check no agent runs: the release installed on your Mac, your own keys and resume, real
job boards, and one real Greenhouse form filled **up to, not including, Submit**. About an hour. Tick each
line and write down anything that looks wrong, with the job and the screen it was on.

**Rozgar never submits and never sends.** You click Submit yourself, only if you really want to apply.
Read every resume change, letter sentence and answer before you approve it.

What the agents already checked, against mocks only: the `.dmg` matches `SHA256SUMS`; the installed app is
signed ad hoc with the hardened runtime and fused; it starts, migrates its encrypted database and quits
cleanly; it ignores the test seams and connects nowhere on a fresh profile; and a test copy made from the
same app code runs setup → discovery → prepare → approve → fill → "Did you submit?" → Applied + tracker row
without ever submitting.

## 0. Build or download
- [ ] Either you built it (`npm ci && npm run dist:mac`, files in `release/`), or you have
      `Rozgar-<version>-<arch>.dmg` and `SHA256SUMS` from whoever built it. Use the `arm64` file on Apple
      silicon, `x64` on Intel.
- [ ] Prerequisites are installed: a LaTeX engine (MacTeX or BasicTeX for `pdflatex`, or
      `brew install tectonic`; Rozgar does not include one), Google Chrome or Microsoft Edge, and either
      Ollama with a model or an Anthropic API key.

## 1. Verify the checksum
- [ ] In Terminal, in the folder with both files: `shasum -a 256 -c --ignore-missing SHA256SUMS`. It prints
      one line for the `.dmg`, and that line says **OK**. (`--ignore-missing` skips files you did not
      download, such as the `.blockmap`.)
- [ ] If the `.dmg` line says **FAILED**: stop, delete the file, get a new copy. Do not open it.

## 2. Install and first launch
- [ ] Double-click the `.dmg`, drag **Rozgar** to **Applications**, eject the Rozgar disk.
- [ ] In Applications, **right-click Rozgar → Open → Open** (once; it is signed ad hoc, not with an Apple
      Developer ID). If macOS only offers **Done**: System Settings → Privacy & Security → **Open Anyway**.
- [ ] macOS asks whether Rozgar may use your login keychain: **Always Allow**. (It stores the key that
      encrypts your data, as "rozgar Safe Storage".)
- [ ] **Set up Rozgar** opens. No warning about a missing LaTeX engine, browser or AI (Ollama) is shown
      at the top of the window (if one is, install what it names and restart Rozgar).
- [ ] If FileVault is off on this Mac, a notice at the top recommends turning it on. That is a
      recommendation, not a missing install: turn FileVault on (System Settings → Privacy & Security →
      FileVault) or dismiss the notice. Rozgar encrypts its own database either way.
- [ ] Quit (⌘Q) and open Rozgar again from Applications with a normal double-click: it opens without the
      security dialog.

## 3. First run, with your keys
- [ ] Import your master `.tex` resume. The result reads "Master resume: N added, N updated, N kept as
      they were." and "N entries from your resume are in your content pool."; **Content** shows your real
      roles, projects, bullets and skills, nothing missing or made up.
- [ ] Save your details (name, email, phone, city, province, status in Canada, sponsorship).
- [ ] AI: **Use Ollama** shows "Ollama is running" with your models, or add your Anthropic key and confirm
      the data terms.
- [ ] Choose your tracker folder (a normal local folder, not iCloud Drive / OneDrive / Dropbox / Google
      Drive): `Tracker.xlsx` appears in it.
- [ ] Optional: Adzuna keys; Gmail (Google's consent screen shows "Manage drafts and send emails",
      `gmail.compose`; Rozgar's code only creates drafts).
- [ ] **Find jobs now** finishes with real postings, then **Finish setup** opens the review queue.
- [ ] Later, with Rozgar open past one of the times under Settings → Sources → **Schedule and limits**:
      the review queue's **Recent runs** list shows a **Scheduled** (or **Catch-up**) run. Finishing the
      setup turns the schedule on even if you skipped **Find jobs now** (B4-01).

## 4. Real discovery
- [ ] The queue has jobs in Canada (or remote-Canada) that fit your searches; scores differ from job to
      job; French postings are marked.
- [ ] **Recent runs** (review queue, below the search controls) shows the run with Found / New /
      Problems.

## 5. Prepare one real job (a Greenhouse posting)
- [ ] Pick a job whose **Apply** link is on `job-boards.greenhouse.io` or `boards.greenhouse.io`, then
      **Prepare application**.
- [ ] Resume tab: **every changed line is true** and comes from your own content.
- [ ] Cover letter: read **every sentence**; each is true and points to your own content. Edit anything
      you would not say, then save.
- [ ] Answers: Profile answers are filled; blank required ones are marked. Check each answer.
- [ ] The ATS check passes. **Open resume PDF** and **Open cover-letter PDF** open the files Rozgar will
      upload; they look right.
- [ ] With Claude: **Preview what is sent to the AI** shows no email, phone or address.

## 6. Approve and fill (up to Submit)
- [ ] **I reviewed this: approve version N**, then **Fill the application form**. A Chrome/Edge window
      opens with the real Greenhouse form filled and your resume attached.
- [ ] Rozgar did **not** press Submit. Check every field on the form and fix anything.
- [ ] Closing the last tab of that window closes the Rozgar browser; that is expected, and the next
      **Fill the application form** opens it again.
- [ ] **You** click Submit, only if you want to apply (otherwise close the tab and answer **No** later).

## 7. Applied and tracker
- [ ] After you submit and the confirmation page shows, Rozgar shows **Applied** (if you closed the tab,
      **Applications** asks "Did you submit your application for … ?"; answer it).
- [ ] `Tracker.xlsx` has a new row with the company, position, link and status **Applied**, and a
      `Rozgar ID` like `RZ-12`.
- [ ] Change that row's status to **Interview** in Numbers or Excel (keep it `.xlsx`), save, switch back
      to Rozgar: Applications shows it under Interview within about a minute. Settings → Tracker shows
      **Last synced**.

## 8. What to check for privacy
- [ ] Logs: `~/Library/Application Support/rozgar/logs/rozgar.log` (Finder → Go → Go to Folder…). Search
      it for your API keys, your email address, your phone number and a line of your resume: none of them
      is there.
- [ ] Data: `~/Library/Application Support/rozgar/data/rozgar.db` is encrypted: `head -c 16` of it in
      Terminal does **not** print `SQLite format 3`.
- [ ] Optional: Activity Monitor → Network (or Little Snitch / LuLu): Rozgar connects only to the job
      boards and services you turned on (Greenhouse/Lever/Ashby APIs, Adzuna, Jooble, Job Bank, Anthropic
      if you use Claude, Google for Gmail, GitHub/your portfolio if you imported them) and to `127.0.0.1`
      for Ollama. The Chrome/Edge window it opens visits the application form's site.
- [ ] Settings → AI usage shows a cost you expect (zero with Ollama only).
- [ ] Settings → Your data → **Export** asks for Touch ID or your password and makes a zip without API
      keys.

## 9. Clean up (optional)
- [ ] Settings → Your data → **Delete everything** removes Rozgar's data and opens the setup again. Your
      tracker and resume files stay. To remove Rozgar itself, drag it from Applications to the Bin and, in
      Keychain Access, delete "rozgar Safe Storage".

Anything that looks wrong: note it with the screen and the job, and the matching lines of `rozgar.log`.
