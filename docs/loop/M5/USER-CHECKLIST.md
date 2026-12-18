# M5 — what to check yourself

1. **Smoke-test the new job sites.** Agents never touch the real internet, so these field names are only "medium confidence". Pick one real board of each type from your spreadsheets and run:
   `ROZGAR_SMOKE_LIVE=1 npx tsx scripts/smoke/boards-m5.mjs smartrecruiters:<CompanyId> workable:<account> recruitee:<company> workday:<careers-site URL>`
   The exact arguments are in `scripts/smoke/README.md`. Paste the output to Claude if any count is 0, or if a field shows as missing.
2. **Import your files.**
   - `npm run dev` → Watchlist → Import companies… → pick `canada_companies_BC_ON_tech_only.xlsx`.
   - Look over the preview and tick any review rows you want.
   - Click Import.
   - Repeat with the AB/MB/NL/NS file.
3. **Run a discovery** ("Search now"). The new boards should show up in the run report.
4. **Check careers pages.**
   - Settings → Watchlist → **Check now**.
   - The first run only records each page, so it raises no alerts.
   - The run takes a while: about 2,500 pages, with polite spacing between requests.
   - Alerts appear from the next day's run.
5. **Review the "Needs review" filter** in the Watchlist. Fix links where you know the right careers page.
