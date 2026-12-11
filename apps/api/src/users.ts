import type { AuthUser } from '@organizer/auth';
import type { DB } from '@organizer/db';
import { sql, type Kysely } from 'kysely';
import { UserForbiddenError, type CurrentUser } from './plugins/auth.js';

const MAX_NAME = 80; // users.display_name check (1..80)

/**
 * The display name from the claims: the first non-empty trimmed value of name,
 * preferred_username, the local part of email; cut to 80 characters. Undefined
 * if none is usable.
 */
export function displayNameOf(user: AuthUser): string | undefined {
  const candidates = [user.name, user.username, user.email?.split('@')[0]];
  for (const c of candidates) {
    const v = c?.trim();
    // Cut by code points so a surrogate pair is not split (char_length counts code points).
    if (v) return [...v].slice(0, MAX_NAME).join('');
  }
  return undefined;
}

/**
 * Maps a verified caller to `users.id`, creating the user on first sign-in (the
 * schema triggers add the personal space and its owner membership in the same
 * transaction). Runs as `organizer_auth` (ADR-009). Email and display name are
 * refreshed from the claims, and so is `email_verified` (a missing claim stores false); an unchanged row is only read (no lock, no write). A concurrent first
 * sign-in waits on the unique index and takes the update/select path.
 * Throws `UserForbiddenError` when the token has no email (users.email is not null).
 */
export async function resolveUser(db: Kysely<DB>, authUser: AuthUser): Promise<CurrentUser> {
  const email = authUser.email?.trim();
  if (!email) throw new UserForbiddenError('missing_email_claim');
  // With an email, its local part or the email itself is a usable name.
  const displayName = displayNameOf(authUser) ?? [...email].slice(0, MAX_NAME).join('');
  const sub = authUser.sub;
  const emailVerified = authUser.emailVerified === true;
  const id = await db.transaction().execute(async (trx) => {
    await sql`set local role organizer_auth`.execute(trx);
    // Common case: a known user with unchanged claims; a plain read, no row lock or write.
    // email is compared as text so a case-only change (citext equal) is still stored.
    const found = await sql<{
      id: string;
      email: string;
      display_name: string;
      email_verified: boolean;
    }>`
      select id, email::text as email, display_name, email_verified
        from users where keycloak_sub = ${sub}`.execute(trx);
    const row = found.rows[0];
    if (
      row &&
      row.email === email &&
      row.display_name === displayName &&
      row.email_verified === emailVerified
    )
      return row.id;
    const upserted = await sql<{ id: string }>`
      insert into users (keycloak_sub, email, display_name, email_verified)
      values (${sub}, ${email}, ${displayName}, ${emailVerified})
      on conflict (keycloak_sub) do update
        set email = excluded.email, display_name = excluded.display_name,
            email_verified = excluded.email_verified
        where (users.email::text, users.display_name, users.email_verified)
          is distinct from (excluded.email::text, excluded.display_name, excluded.email_verified)
      returning id`.execute(trx);
    if (upserted.rows[0]) return upserted.rows[0].id;
    const again = await trx
      .selectFrom('users')
      .select('id')
      .where('keycloak_sub', '=', sub)
      .executeTakeFirstOrThrow();
    return again.id;
  });
  return { id, sub };
}
