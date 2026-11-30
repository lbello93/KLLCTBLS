# kllctbls CRM

This is the lead CRM for kllctbls. It runs as a Google Apps Script web app, and its data lives in a Google Sheet.

- `Code.gs` is the backend. It handles the Sheet storage, logins and roles, the lead flow, and the website form intake.
- `Index.html` is the whole front end: dashboard, pipeline board, leads, tasks, team and settings.
- `appsscript.json` is the project manifest: the time zone and the web app access settings.

This folder is not part of the website build, and Vercel doesn't deploy it.

## The flow

```
Website form ─► Call (TAT, 1 hour) ─┬─ picked up ───────────────────────────► Presentation ─► Final call ─► Contract signed
                                    └─ no answer ─► Email brochure ─► Awaiting reply ─┘ (reply)
Manual lead ───────────────────────────────────► Email brochure
```

- **Tasks:** each stage creates its own task automatically: the call, emailing the brochure, the reply follow-up, the presentation, and the final call. Moving a lead closes its open tasks.
- **Partners:** external partners are attached at the Presentation stage.
- **Custom tasks:** the founder or team can add tasks and assign them to themselves, any team member, or a partner attached to that lead.
- **Dead leads:** marking a lead as a dead lead moves it to **Leads → Dead leads**. **Revive** puts it back into the flow at any open stage, with a fresh task.
- **Skipping stages:** founders can start a new lead at any stage, and move any lead to any stage from the lead panel.
- **Task timeline:** each lead's tasks show as a timeline in its panel: overdue, today, upcoming, then done.
- **Reminder emails:** under **Settings → Email reminders go to**, founders can add as many recipients as they need. The lead's owner is always emailed too.
- **Missed call alerts:** a check runs every 15 minutes. If a website lead hasn't been called within the TAT, it emails the lead owner and the alert list.

## Roles

| Role | Sees | Can do |
|---|---|---|
| Founder | Everything | Everything, plus Team & partners, password resets, Settings, deleting leads |
| Team member | Every lead | Create, edit and move leads, attach partners, assign tasks, add notes |
| External partner | Only the leads they're attached to (with POC contacts; this can be turned off in Settings) | Add notes, tick off tasks assigned to them |

Passwords are salted and hashed in the Users sheet, and sessions last 6 hours.
- **The founder** resets anyone's password from **Team & partners**, which shows a temporary password. Everyone has to change a temporary password the first time they sign in.
- **If the founder is locked out,** open the Sheet and use **kllctbls CRM → Reset founder password**. Only people with edit access to the Sheet can run this.

## Set up (about 10 minutes)

1. Create a Google Sheet called **kllctbls CRM** and open **Extensions → Apps Script**.
2. Replace the contents of `Code.gs` with this folder's `Code.gs`.
3. Click **+ → HTML** and name the file `Index`. Paste in `Index.html`.
4. Optional: in **Project Settings**, tick *Show "appsscript.json"*, then paste in this folder's `appsscript.json`. Change `timeZone` if you need to.
5. Save. Reload the Sheet, then open **kllctbls CRM → Set up / repair** and approve the permissions it asks for. This creates the tabs, the default settings and your founder login, and shows you a **temporary password**. It also installs the 15-minute missed-call check.
6. In Apps Script, go to **Deploy → New deployment → Web app**. Set **Execute as: Me** and **Who has access: Anyone**, then **Deploy** and copy the `/exec` URL.
7. Open that URL, sign in with your email and the temporary password, and set your own password.
8. Under **Team & partners**, add LEO and the rest of the team. Then, under **Settings → Website leads go to**, choose LEO.

### Connect the website form

Send the `/exec` URL to Claude, or paste it into `SITE.formEndpoint` in `build.mjs` yourself. Then run `node build.mjs` and push. From then on, every contact-form submission becomes a lead at the Call stage, and the owner and alert emails are notified.

### Updating the code later

Paste in the new files, then go to **Deploy → Manage deployments**, click edit (✎) on the existing deployment, set **Version** to **New version**, and click **Deploy**. Keep the same deployment so the URL doesn't change.

## Preview without Google

Opening `Index.html` straight in a browser runs it in preview mode with sample data, and nothing is saved. Add `?as=founder@example.com`, `?as=leo@example.com` or `?as=hello@slabworks.example` to the address to see the founder, team member or partner view.

## Sheet tabs

- **Users, Leads, Tasks, Activity, Settings:** each has one header row, and the backend finds columns by header name.
- **Editing in the Sheet:** you can view and filter the data directly, but don't rename the headers.
- **Settings:** this tab is easiest to edit from the CRM's Settings page.
