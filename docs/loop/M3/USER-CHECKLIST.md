# M3 check on your own data

A short run-through with your real resume, about 45 minutes. Setup instructions are in
[docs/setup/FIRST-RUN.md](../../setup/FIRST-RUN.md). Tick each line; write down anything that looks wrong,
with the job and the screen it was on.

**Rozgar never submits and never sends.** Even so, read every letter and answer before you approve it.
Nothing you approve should be untrue.

## Before you start
- [ ] MacTeX/MiKTeX or Tectonic, and Chrome or Edge, are installed. No warning about them shows at the
      top of the window.
- [ ] You picked an AI: Ollama is running with a model, or you have an Anthropic API key.
- [ ] Your tracker folder is a normal local folder (not iCloud Drive, OneDrive, Dropbox or Google Drive).

## 1. Setup (first start)
- [ ] `npm run dev` opens **Set up Rozgar**.
- [ ] Import your master `.tex` resume. The result reads "Master resume: N added, N updated, N kept as
      they were." and then "N entries from your resume are in your content pool."; Content shows your
      real roles, projects, bullets and skills, with nothing missing or made up.
- [ ] Save your details. Profile shows them. If you write the cover-letter motivation paragraph, the
      preview shows where it goes; it is used word for word in every letter.
- [ ] Click a link to a full screen (e.g. **Content**): a **Back to setup** bar is shown, and it takes you
      back to the same step.
- [ ] AI step: Ollama shows "running" with your models, or Claude asks you to confirm the data terms.
- [ ] Tracker step creates `Tracker.xlsx` in your folder.
- [ ] Optional: Adzuna keys saved; Gmail connected. Google's consent screen asks for one permission,
      "Manage drafts and send emails" (`gmail.compose`, the narrowest one that allows drafts); Rozgar's
      code only creates drafts and never sends.
- [ ] Quit halfway once and start again: the setup opens at the step you left.
- [ ] **Find jobs now** finishes, and **Finish setup** opens the review queue.

## 2. Review queue
- [ ] The jobs are in Canada and fit your role. Scores differ from job to job.
- [ ] Skip one job: it leaves the queue.

## 3. One application through a form (Greenhouse, Lever or Ashby)
- [ ] **Prepare application**. The resume tab shows what changed against your master resume.
      **Every changed line is true** and comes from your own content.
- [ ] Cover letter: **read every sentence.** Each one should be true and point to your own content.
      Edit anything you would not say yourself, then save. (Once, before saving, press ⌘Q / close the
      window: Rozgar asks "Leave without saving?"; choose **Stay in Rozgar** and your edit is still there.)
- [ ] Answers: questions from your Profile are filled; blank required ones are marked. Check each answer.
      With many blank required questions, the approval panel shows their count, a **Show the … blank
      questions** list and a link to the Answers tab; the approve button stays in view.
- [ ] The ATS check passes. **Open resume PDF** (next to the ATS check) and **Open cover-letter PDF**
      (Cover letter tab) open the files Rozgar will upload, in your PDF viewer; they look right.
- [ ] **I reviewed this: approve version N** (N is the version shown), then **Fill the application
      form**. A Chrome/Edge window opens with the form filled.
- [ ] Rozgar did **not** press Submit. Check the form, fix anything, and submit it yourself if you
      really want to apply (or close the tab).
- [ ] After you submit, the app shows **Applied** and `Tracker.xlsx` has a new row. If you closed the
      tab, Applications asks "Did you submit?".

## 4. One email application (if Gmail is connected)
- [ ] Prepare, read and approve. **Create Gmail draft**.
- [ ] In Gmail, the draft has the letter and your resume attached. It was **not sent**.
- [ ] Send it yourself (or delete it), then click **I submitted it: mark as applied** in Rozgar.

## 5. Tracker
- [ ] In `Tracker.xlsx`, change one status to **Interview** and save.
- [ ] Back in Rozgar with Applications open (switch to the window or run a search): within a few seconds
      (at most about a minute: Rozgar reads the file at most every 30 s, and the list refreshes every 30 s)
      it shows the application under Interview, without leaving the screen. You don't need to switch
      again: a switch inside the 30 s pause is read when the pause ends (M4-1).
- [ ] Settings → Tracker shows **Last synced** with the time of that read.

## 6. Privacy checks
- [ ] With Claude: open **Preview what is sent to the AI** on an application. Your email, phone and address
      are not in it.
- [ ] Settings, AI usage shows a cost you expect.
- [ ] Settings, Your data, **Export** asks for Touch ID or your password, then creates a zip. It has no API keys in it.

## 7. Clean up (optional)
- [ ] Settings, Your data, **Delete everything** removes Rozgar's data and opens the setup again.
      Your tracker file and resume file stay where they are.
