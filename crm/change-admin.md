# Change the CRM admin (Google account owner)

How to move the kllctbls CRM to a different Google account without the website contact form going down.

**What moves with the Google Sheet:**
- every lead, task and note;
- the code (Apps Script);
- the settings;
- everyone's CRM login.

**What the new owner has to redo:**
- the CRM web link (`/exec`);
- the 15-minute missed-call check;
- the account that sends the CRM's emails.

Do the steps in order. The current owner keeps access until the last step, so the old link keeps working while the new one is set up.

## Steps

### 1. Current owner: hand over the Sheet

1. Open the **kllctbls CRM** Google Sheet and click **Share**.
2. Add the new account as an **Editor**.
3. Open the menu next to their name and choose **Transfer ownership**.
4. The new owner accepts from the email Google sends them.

Stay on as an editor until step 6.

### 2. New owner: run setup

1. Open the Sheet and reload the page.
2. Run **kllctbls CRM → Set up / repair** and approve the permissions it asks for.

This starts the missed-call check under the new account. Leads, logins and settings are not changed.

### 3. New owner: publish a new CRM link

1. In the Sheet, open **Extensions → Apps Script**.
2. Go to **Deploy → New deployment → Web app**.
3. Set **Execute as: Me** and **Who has access: Anyone**, then click **Deploy**.
4. Copy the new link that ends in `/exec`.

The current link keeps running as the old owner, so it cannot be handed over. Every new owner publishes their own.

### 4. Point everything at the new link

1. **In the CRM:** go to **Settings → CRM link**, paste the new link and click **Save settings**. This link goes into every notification email.
2. **On the website:** whoever maintains the site replaces the old link with the new one in two places, then rebuilds and pushes:
   - `SITE.formEndpoint` in `build.mjs`, which is where the contact form posts;
   - the two `/crm` redirects in `vercel.json`, which power `kllctbls.com/crm`.
3. **Optional:** also update `crmUrl` under `DEFAULTS` in `crm/Code.gs`. It's only used when the Settings tab has no CRM link.

### 5. Test it

1. Wait for the website to finish deploying, then submit the contact form on kllctbls.com with a service selected.
2. Check that a lead appears in the CRM at **Call**.
3. Check that the alert email comes from the **new owner's** Gmail.
4. Open `kllctbls.com/crm` and make sure it reaches the sign-in page.

### 6. Old owner: clean up, only after step 5 works

1. **Remove the old check:** in Apps Script, open **Triggers** (the clock icon) and delete the old owner's `checkTat` trigger. Otherwise late-call alerts are sent twice.
2. **Retire the old link:** go to **Deploy → Manage deployments**, select the old deployment and click **Archive**.
3. **Optional:** remove the old account from the Sheet's sharing.

## Good to know

- **CRM logins stay the same.** Founder, team and partner logins live in the Users tab, so nobody needs a new password.
- **Emails change sender.** New-lead, task and late-call emails are sent from the new owner's Gmail. A free Gmail account can send about 100 emails a day.
- **Company accounts limit transfers.** Google Workspace only allows ownership transfers inside the same organization. Personal Gmail to personal Gmail works normally.
- **Starting on a new Sheet instead?** Old leads, tasks and logins stay in the old Sheet. Copy the rows from each tab (Leads, Tasks, Activity, Users) into the same tab of the new Sheet, below the headers. New lead numbers continue from the highest copied number. Then set `crmUrl` in the new Sheet's Settings tab to the new link.
- **Lost the founder password?** The new owner can reset it from the Sheet with **kllctbls CRM → Reset founder password**.
