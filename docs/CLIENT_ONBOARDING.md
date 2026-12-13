# Client onboarding guide

This is for you, the operator, when setting up a new business customer. It takes about 30
minutes on a call.

## Before the call
- [ ] Ask the client for:
  - the documents customers ask about (price list, services, timings, FAQs, refund or
    cancellation policy, location and parking, payment options);
  - the website platform they use (WordPress, Wix, Shopify, custom);
  - who on their team should get new-lead emails.
- [ ] For WhatsApp follow-ups, which need Growth or above: confirm that the
  `lead_welcome`-style templates are approved in your Meta WhatsApp account.

## During the call
1. **Create the account.** Send the client to `https://YOUR_DOMAIN/register`. They create
   their own login (you never handle their password). They then complete onboarding with the
   business name, industry, phone and city.
2. **Set the plan.** In `/admin/tenants`, set their plan and status (trial ends after 14 days
   by default).
3. **Business profile.** In Settings → Business, check the phone number (it is used in
   messages) and add the new-lead notification emails.
4. **Knowledge base.**
   - In Knowledge base, upload documents. They're ready in seconds to a minute.
   - Text-based PDFs work. Scanned PDFs need OCR first: ask for a Word version, or use Google
     Docs "Open with" to convert.
   - **Tip:** a one-page "FAQ" Word document written as questions and answers gives the best
     results.
5. **Assistant settings.** In Settings → AI assistant:
   - Set the assistant's name (for example "Asha from Sunrise Dental").
   - Set the welcome message.
   - Add instructions such as "Always share the emergency number for pain or swelling" or
     "Reply in Hinglish if the customer writes in Hinglish".
6. **Test it.** In AI assistant, ask the 10 questions their customers ask most. Where an
   answer is missing, add it to the FAQ document and re-upload.
7. **Install it on the website.** In Settings → Website widget, copy the one-line script.
   - **WordPress:** use the *WPCode* or *Insert Headers and Footers* plugin and paste it into
     the footer.
   - **Wix:** Settings → Custom Code → Body end.
   - **Shopify:** `theme.liquid` before `</body>`.
   - Then add the site in **Allowed websites** (for example `https://www.theirsite.in`) so
     other sites can't use their widget.
8. **Automation.** In Automations → New workflow → *Instant welcome email*. Optionally add
   *3-day follow-up*. Explain that sequences stop automatically when a lead is marked Won or
   Lost.
9. **WhatsApp AI (Growth plan and above).**
   - The business needs a WhatsApp Business Platform number in Meta (WhatsApp Manager). A
     number already used in the WhatsApp Business *app* must be migrated first.
   - In Settings → WhatsApp, paste the **Phone number ID** and display number, and keep
     *AI auto-reply* on.
   - In the Meta app's webhook settings, paste the webhook URL shown on that screen with the
     verify token from the platform operator, and subscribe to **messages**.
   - Send a test message from a personal phone. It appears in **Inbox** with the AI's answer.
   - Show the team **Take over** (the AI pauses for that chat) and **Hand back to AI**.
   - For appointment reminders on WhatsApp, get an `appointment_reminder` template approved.
10. **Team.** In Settings → Team, invite the front desk or sales staff as **Members**.

## After the call (first week)
- Day 1: check that test leads arrived and that emails were delivered (Automations → Messages
  sent).
- Day 1: if they have an existing customer list, use Leads → Import CSV.
- Day 3: review conversations (Inbox, and AI assistant → conversation list) with the client and add
  missing answers to the knowledge base.
- Day 7: show them the Overview dashboard (lead sources, win rate) and convert the trial.

## Client FAQ (share with customers)
- **Is our data private?** Yes. Each business's data is isolated in the database, your
  documents are not used to train AI models, and you can delete them at any time.
- **What if the assistant doesn't know?** It says so and invites the visitor to leave their
  number, which becomes a lead.
- **Can we turn it off?** Yes: Settings → Website widget → Widget enabled.
