# Running Rozgar for the first time

Rozgar runs on your computer. It finds Canadian job postings, tailors your resume and cover letter to
each one, and fills in application forms. **It never presses Submit and never sends an email.** You
check everything and send it yourself.

## 1. Install what Rozgar needs

| What | Why | How |
|---|---|---|
| Node.js 22.12 or newer | Runs Rozgar from the source code (not needed for the installed app, see [INSTALL.md](INSTALL.md)) | nodejs.org, or `brew install node` |
| A LaTeX engine | Builds your resume and cover letter as PDFs. **Rozgar does not include one.** It uses `pdflatex` when it finds one (preferred), otherwise Tectonic | macOS: **MacTeX** (tug.org/mactex) or the smaller **BasicTeX** (same site), both give `pdflatex`. Windows: **MiKTeX** (miktex.org). Alternative: **Tectonic**, `brew install tectonic` (tectonic-typesetting.github.io) |
| Google Chrome or Microsoft Edge | Rozgar fills application forms in its own Chrome or Edge window | Install either one as usual |
| AI, pick one | Scores jobs and writes the drafts | **Ollama** (ollama.com) runs on your computer, free and private. **Claude**: an API key from console.anthropic.com; you pay Anthropic per use |

If you choose Ollama, download a model once in a terminal, for example `ollama pull llama3.1:8b`.

Optional:
- **Adzuna** API keys (free, developer.adzuna.com) for more job results.
- **Gmail drafts** for postings that ask you to apply by email. This needs your own Google OAuth
  client; follow [GMAIL.md](GMAIL.md).

## 2. Start Rozgar

Installed from the `.dmg`: see [INSTALL.md](INSTALL.md), then open Rozgar from Applications. From the
source code, in the Rozgar folder:

```sh
npm ci
npm run dev
```

The first start opens **Set up Rozgar**. It has six short steps. Every step can be skipped and done later,
and if you leave halfway, the setup opens again at the same step next time.

1. **Import your master resume.** Choose your `.tex` file. Rozgar only tailors from what is in it.
2. **Your details.** Your name, email, phone, city, status in Canada and whether you need sponsorship.
   You can also write a **cover-letter motivation paragraph**. Rozgar pastes it word for word into every
   cover letter, so write it for employers (why this work interests you), not wishes meant for you only
   (salary, remote only). A preview shows where it goes. Leave it empty for no such paragraph.
   If you type here and press **Skip this step**, Rozgar asks before it drops what you typed.
3. **Choose where AI runs.** Ollama: the step shows whether Ollama is running and which models it has.
   Claude: save your API key, then read the data terms and confirm.
4. **Tracker folder.** Pick a folder on this computer. Rozgar creates `Tracker.xlsx` there.
5. **Adzuna and Gmail** (optional).
6. **Find your first jobs.** Runs a search now. After that, Rozgar searches twice a day on its own.
   Without AI (step 3) the postings are found but cannot be scored, so the review queue stays empty and
   says so, with a link to Settings, AI.

The setup links to full screens (Content, Profile, Settings) for the parts it does not cover. A
**Back to setup** bar above those screens returns you to the step you left.

## 3. If something is missing

Rozgar tells you at start-up, in the bar at the top of the window:

- **"Rozgar could not find a LaTeX engine"**: Rozgar does not include one. Install MacTeX or BasicTeX
  (macOS) or MiKTeX (Windows), which give `pdflatex` (preferred), or Tectonic (`brew install tectonic`),
  then restart Rozgar. Rozgar looks on your `PATH` and in `/Library/TeX/texbin`, `/opt/homebrew/bin`
  and `/usr/local/bin`, so the installed app finds them even when started from the Dock.
  Until then, prepared applications show "No LaTeX engine found" in the ATS check and have no PDF.
- **"Rozgar could not find Google Chrome or Microsoft Edge"**: install one, then restart Rozgar.
  You can still review jobs, prepare applications and create Gmail drafts.
- **"Ollama is not running"** (in the setup and in Settings, AI): start the Ollama app (or run
  `ollama serve`), then click **Check again**. If a task fails with "The Ollama model … is not
  installed", run `ollama pull <model>` or pick an installed model in Settings, AI.

Details of any other problem are in `rozgar.log`, in Rozgar's data folder.

## 4. Privacy

- Your resume, profile, jobs and applications stay in an **encrypted database on this computer**.
  API keys are stored encrypted with your system keychain and are never shown again.
- **Local AI (Ollama):** nothing leaves your computer.
- **Cloud AI (Claude):** your resume content and the job text go to Anthropic. Before anything is sent,
  Rozgar removes your phone, email, address, salary expectation, work authorization and self-identification.
  Settings, AI usage shows what Rozgar estimates you spent. On the review screen, **Preview what is
  sent to the AI** shows exactly what would be sent.
- **Gmail:** Rozgar asks Google for the `gmail.compose` permission, which Google's consent screen
  describes as "Manage drafts and send emails": Google offers no drafts-only permission. Rozgar's code
  only ever creates drafts; it never sends and never reads your email. You send each draft yourself.
- **Tracker.xlsx** holds job descriptions and your statuses. Keep it out of iCloud Drive, OneDrive,
  Dropbox and Google Drive; Rozgar warns you if the folder is synced.
- **Settings, Your data** lets you export everything, or delete everything Rozgar stored on this
  computer (your Tracker.xlsx and your original resume file stay where they are).
