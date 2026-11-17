# Connecting Gmail to Rozgar

Rozgar can put each email application into your Gmail **Drafts** folder: the recipient, the subject,
your cover letter and your resume PDF, ready for you to check and send yourself. **Rozgar never sends
email.** It only creates drafts.

To do this safely, Gmail access goes through **your own** Google Cloud "app". You create it once
(about 15 minutes, free, no credit card), then paste two values into Rozgar. Nobody else, not even the
person who gave you Rozgar, can use your app or see your mail.

You need a Google account (the Gmail address you apply from) and a web browser.

---

## Part 1: Create a Google Cloud project

1. Open <https://console.cloud.google.com/> and sign in with the Gmail account you will apply from.
   If Google asks you to accept the Terms of Service, tick the box and click **Agree and continue**.
2. At the top left, next to the "Google Cloud" logo, click the **project picker** (it says
   "Select a project" or shows a project name).
3. In the window that opens, click **New project** (top right).
4. **Project name:** type `Rozgar`. Leave **Location** as it is ("No organization" is fine).
5. Click **Create**. Wait a few seconds for the notification bell to say the project was created.
6. Open the project picker again and click **Rozgar**, so it is the selected project. The name now
   shows at the top of the page. Every step below must happen inside this project.

## Part 2: Turn on the Gmail API

1. In the search bar at the top, type `Gmail API` and click the result **Gmail API** (it says
   "Google Enterprise API" or "Marketplace" underneath).
2. Click the blue **Enable** button. Wait until the page changes to the Gmail API overview.

## Part 3: Set up the consent screen (keep it in "Testing")

Google calls this part the **Google Auth Platform** (older screens call it the "OAuth consent screen").

1. Open the menu (☰, top left) → **APIs & Services** → **OAuth consent screen**. If you see a
   **Get started** button, click it.
2. **App information**
   - **App name:** `Rozgar`
   - **User support email:** pick your own Gmail address.
   - Click **Next**.
3. **Audience:** choose **External**, then click **Next**.
   (External is right even though only you will use it. "Internal" is only for company Workspace accounts.)
4. **Contact information:** type your Gmail address, then click **Next**.
5. **Finish:** tick "I agree to the Google API Services: User Data Policy", click **Continue**, then
   **Create**.
6. Add yourself as a test user:
   - In the left menu, click **Audience**.
   - Check that **Publishing status** says **Testing**. **Leave it in Testing. Do not click
     "Publish app".** (Publishing would ask Google for a security review you do not need.)
   - Under **Test users**, click **+ Add users**, type your own Gmail address, and click **Save**.
     Only addresses on this list can connect. If someone else on your computer also uses Rozgar
     with a different Gmail account, add their address too, or better, let them create their own app.
7. Add the Gmail permission:
   - In the left menu, click **Data Access**.
   - Click **Add or remove scopes**.
   - In the filter box, type `gmail.compose`. Tick the row
     `https://www.googleapis.com/auth/gmail.compose` ("Manage drafts and send emails").
     If it does not show up, paste `https://www.googleapis.com/auth/gmail.compose` into
     **Manually add scopes** at the bottom and click **Add to table**.
   - Click **Update**, then **Save** at the bottom of the page.

   Tick only this one. Rozgar asks for `gmail.compose` and nothing else, and it refuses a sign-in that
   grants more. This permission cannot read your inbox. Google has no "drafts only" permission, so
   the name mentions sending, but Rozgar's code can only create drafts: a test fails the build if
   any code to send mail is added.

## Part 4: Create the Desktop OAuth client

1. In the left menu, click **Clients** (older screens: **APIs & Services → Credentials →
   + Create credentials → OAuth client ID**).
2. Click **+ Create client**.
3. **Application type:** choose **Desktop app**. (It must be "Desktop app". Rozgar receives Google's
   answer on your own computer at `http://127.0.0.1`, and only this type allows that.)
4. **Name:** `Rozgar desktop` (anything works).
5. Click **Create**.
6. A window shows your **Client ID** (ends with `.apps.googleusercontent.com`) and your
   **Client secret** (starts with `GOCSPX-`). **Copy both right now**, or click **Download JSON** and
   keep the file somewhere private. Google may never show the secret again. If you lose it, open the
   client, add a new secret and delete the old one.

Treat the client secret like a password: do not email it or post it anywhere. Rozgar stores it in your
computer's keychain (macOS Keychain / Windows Credential protection), never in a plain file.

## Part 5: Paste the values into Rozgar and connect

1. In Rozgar, open **Settings → Gmail**.
2. Paste the **Client ID** into **Google OAuth client ID** and the **Client secret** into
   **Google OAuth client secret**, then click **Save**.
3. Click **Connect Gmail**. Rozgar first asks you to confirm it is you: **Touch ID** or your
   **Mac password**, or **Windows Hello** on Windows. If your computer has none of these, you see a
   confirmation dialog instead.
4. Your web browser opens a Google sign-in page. Choose your Gmail account.
5. Google shows **"Google hasn't verified this app"**. This is expected: the app is yours and is in
   Testing. Click **Continue** (on some screens: **Advanced → Go to Rozgar (unsafe)**).
6. On the permission screen, make sure the Gmail box is **ticked**, then click **Continue**.
7. The browser says **"Gmail is connected. You can close this tab and go back to Rozgar."**
   Close the tab. Rozgar's Settings now show **Connected as you@gmail.com**.

You have 5 minutes from clicking **Connect Gmail** to finish in the browser. After that, click
**Connect Gmail** again.

## The 7-day reconnect (important)

Google ends the sign-in of any app in **Testing** status **7 days** after you connect. That is
Google's rule for unreviewed apps, and it is why the app stays in Testing (no review needed).

- When the 7 days are up, Rozgar's Settings show **Reconnect needed**, and creating a draft
  tells you to reconnect.
- To fix it, click **Connect Gmail** again (steps 3–7 above). It takes about 30 seconds. Your client ID
  and secret stay saved.
- Nothing is lost while Gmail is disconnected. Rozgar just can't create drafts until you reconnect.

## Disconnecting

**Settings → Gmail → Disconnect** (after Touch ID / password / Windows Hello) tells Google to cancel
Rozgar's access, then deletes the saved sign-in from your computer. **Delete all data** (wipe) does
the same.
You can also check or remove access at any time at <https://myaccount.google.com/permissions>
(look for "Rozgar").

## If something goes wrong

| What you see | What to do |
|---|---|
| "Access blocked: Rozgar has not completed the Google verification process" | Your Gmail address is not a test user. Part 3, step 6. |
| "Error 400: redirect_uri_mismatch" or "invalid_request" | The client is not a **Desktop app**. Part 4: create a new client with type Desktop app, then paste the new ID and secret. |
| Rozgar: "Google rejected the OAuth client ID or secret" | A copy/paste slip. Paste both values again (no spaces). If the secret is lost, add a new secret to the client. |
| Rozgar: "Rozgar needs permission to create Gmail drafts" | You unticked the Gmail box on the permission screen. Connect again and leave it ticked. |
| Rozgar: "Gmail access was not granted" | You clicked Cancel in the browser. Connect again. |
| Rozgar: "Reconnect needed" | The 7-day limit. Click **Connect Gmail**. |
| "Gmail API has not been used in project … or it is disabled" | Part 2: enable the Gmail API in the **Rozgar** project. |
| The browser never opened | Rozgar uses your default browser. Set one in your system settings, then try again. |
