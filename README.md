# Pact

An accountability app for two people. Each of you sets a goal and how you'll prove it, you agree on a stake, and every day (or week) you send a photo as proof. An AI referee looks at the photo and decides whether it counts. Miss more often than the pact allows and you owe your buddy the stake.

Live at https://pactwise.netlify.app. You can create an account with an email, or use it without one. You add your name when you start or join a pact, and if you started without an account you can add an email and password later under the ⚙ menu to use it on another device.

## How a pact works

1. You create a pact: your goal, what the proof looks like, daily or weekly, how long it runs, how many misses are allowed, and the stake.
2. Pact gives you a six-character code and an invite link for your buddy.
3. Your buddy opens the link, sees your goal and the stake, adds their own goal and accepts. The pact starts that day.
4. Each period you upload a photo. The referee (Claude Haiku) checks it against your proof description and either accepts it or explains why not.

## How it's built

No build step and no framework: `index.html`, `styles.css`, `app.js`, plus `config.js` with the Supabase URL and publishable key.

| Part | Where |
|---|---|
| Tables, policies and functions | `supabase/schema.sql`, then `supabase/migrations/` in order |
| Photo referee | Supabase edge function `supabase/functions/verify-proof/` |
| Photos | Private storage bucket `ab-proofs` |
