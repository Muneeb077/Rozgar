# Installing Rozgar on a Mac

Rozgar is shared as a `.dmg` file plus a `SHA256SUMS` file. It is **not signed by Apple** (it is signed
"ad hoc", see [SIGNING.md](SIGNING.md)), so you check the file yourself before you open it.

## 1. Before you start

Rozgar does not include these programs. Install them first (details in [FIRST-RUN.md](FIRST-RUN.md)):

| What | Why | How |
|---|---|---|
| A LaTeX engine | Builds your resume and cover letter as PDFs | **MacTeX** or the smaller **BasicTeX** (tug.org/mactex), which give `pdflatex` (Rozgar prefers it). Or **Tectonic**: `brew install tectonic` |
| Google Chrome or Microsoft Edge | Rozgar fills application forms in its own window of one of them | Install either one as usual |
| AI, pick one | Scores jobs and writes drafts | **Ollama** (ollama.com, free, on your Mac) or a **Claude** API key |

Rozgar runs on macOS 13 or newer (Ventura and later). Use the `arm64` file on Apple silicon (M1 and later) and the `x64`
file on an Intel Mac.

## 2. Check the download

Put `Rozgar-<version>-<arch>.dmg` and `SHA256SUMS` in the same folder, open Terminal in that folder and
run:

```sh
shasum -a 256 -c --ignore-missing SHA256SUMS
```

`--ignore-missing` skips files listed in `SHA256SUMS` that you did not download (such as the
`.blockmap`), so only your files are checked. Every line must say `OK`.
If the `.dmg` says `FAILED`, delete it and ask for a new copy: do not open it.

## 3. Install

1. Double-click the `.dmg`. A window with **Rozgar** opens.
2. Drag **Rozgar** to your **Applications** folder.
3. Eject the Rozgar disk (the eject button next to it in Finder).

## 4. Open it the first time

Because Rozgar is not signed by an Apple Developer ID, macOS refuses a normal double-click the first
time ("cannot be opened because Apple cannot check it").

1. In **Applications**, **right-click** (or Control-click) **Rozgar** and choose **Open**.
2. Click **Open** in the dialog.

You do this **once**. After that Rozgar opens normally. On recent macOS versions the dialog may only
offer **Done**: then open **System Settings → Privacy & Security**, scroll to the message about Rozgar
and click **Open Anyway**.

On first start Rozgar asks to use your login keychain (it stores the key that encrypts your data there):
click **Always Allow**. Then **Set up Rozgar** opens; see [FIRST-RUN.md](FIRST-RUN.md).

## 5. Updating

Download the new `.dmg` and `SHA256SUMS`, check them (step 2), quit Rozgar and drag the new version over
the old one in Applications. Your data stays. Because each build is signed ad hoc, macOS may ask about
the keychain again: click **Always Allow**.

## For whoever builds the release

```sh
npm ci
npm run dist:mac              # release/Rozgar-<version>-<arch>.dmg (+ .blockmap) and release/SHA256SUMS
npm run release:install-test  # installs from the .dmg into a temp dir and tests the installed copy
```

`dist:mac` builds for the Mac it runs on (`node scripts/release/dist-mac.mjs --arch x64` after
`npm run build` for the other one). Share the `.dmg` and `SHA256SUMS` together.
