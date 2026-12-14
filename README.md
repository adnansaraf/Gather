# Gather | One shared wedding list

1. In a new Supabase project, open SQL Editor and run setup.sql. Leave the Data API enabled for public. Keep gather_private outside exposed schemas.
2. Under Authentication > Users, create a confirmed email/password user for each family member. Disable public signups. Copy each user's UUID. In SQL Editor run the following once per account with its real UUID.

    insert into gather_private.members(user_id) values ('USER-UUID-HERE') on conflict do nothing;

3. From the project Connect dialog or Settings, copy the project URL (no trailing slash) and publishable key into site/config.js. The browser can read this file. Never put a secret key, service_role key, password or database connection string here.
4. Deploy only the site folder. For Git import on Vercel choose site as Root Directory, Other framework, no build command and serve the root of that folder. Alternatively run npx vercel --prod inside site. Redeploy after changing config.js.
5. Sign in on phone and PC. Test adding a dummy household, updating status, cancelling deletion and confirming deletion. Allow 20 seconds on the second device with the page visible and editor closed. Reloading requires sign-in. If sign-in fails check email confirmation, credentials and membership UUID.
6. For existing guests open the original local Gather file in its original browser and path. Save backup from the transfer panel. In the online version choose Backup and import > Import backup while the shared list is empty. Verify totals before discarding any copy. If two devices have different lists, reconcile them first. Imports do not merge.
7. All approved accounts can view, export, change and permanently delete every household. Back up regularly and protect exported files. Remove access with the SQL below, replacing the UUID.

    delete from gather_private.members where user_id='USER-UUID-HERE';

Online edits require connectivity. If a request times out, check the latest list before repeating it. Concurrent edits use row versions. Two simultaneous new entries with the same name are allowed. This package is for one family, not multiple weddings.
