# NDS MESSAGE — Dark Green v2

## What this build includes
- English interface with automatic left-to-right / right-to-left message direction.
- Supabase email/password sign-in.
- One private conversation per account, discovered through `conversation_members`.
- Message history and live INSERT updates through Supabase Realtime.
- AES-256-GCM encryption in the browser using Web Crypto.
- Image attachment: images are resized to JPEG, encrypted locally, and stored as ciphertext in `messages.ciphertext`.
- PWA manifest and service worker.

## Important setup
1. Replace the files in the root of your GitHub repository with the files in this ZIP. Keep your existing `icon-192.png` and `icon-512.png`.
2. Commit the changes to the `main` branch.
3. Open GitHub Pages and refresh the app. If an old version remains, close the tab and reopen it or clear the site's cached data.
4. In the app, check the Supabase project URL and enter the project's **Publishable key**. Never use a `service_role` or Secret key in the browser.
5. Sign in with one of the two existing Supabase accounts.
6. Both people must enter the exact same strong shared passphrase (at least 20 characters). Share it using a separate secure channel, not this chat.

## Database expectations
This app expects the existing columns:
- `conversation_members(conversation_id, user_id)`
- `conversations(id, title, created_by, created_at)` (title is optional in the UI)
- `messages(id, conversation_id, sender_id, client_message_id, ciphertext, nonce, key_version, message_type, created_at)`

The app expects exactly one conversation membership per signed-in user. Existing SELECT policies must allow members to read their membership, conversation, and messages. The INSERT policy must enforce both `sender_id = auth.uid()` and `is_conversation_member(conversation_id)`. The `messages` table must be included in `supabase_realtime`.

## Security and limitations — read before use
- The shared passphrase is processed with PBKDF2-SHA-256 (310,000 iterations) and used as an AES-256-GCM key. A fixed public application salt is used so both devices derive the same key. The passphrase must be high entropy; use a long random phrase, not a normal password.
- The passphrase is never sent to Supabase and is not stored by the app. Refreshing or locking the page requires entering it again.
- Message content and image bytes are encrypted before database insertion. The server sees metadata (sender, time, type, conversation id, ciphertext size), not plaintext.
- Images are resized and limited to about 1.5 MB after compression because encrypted image bytes are stored in the `messages` table. For larger media, a private Storage bucket with encrypted object uploads is a better next step.
- This is a practical first implementation, not a professionally audited cryptographic product. Do not use it for highly sensitive communications until it has been security-reviewed and tested on both devices.
- The current design uses one shared conversation key. If either person leaves the conversation or the passphrase is exposed, rotate the key and re-encrypt or start a new conversation.
- The app depends on the Supabase JS CDN and Google Fonts; first load requires internet access.
