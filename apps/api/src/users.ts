import type { AuthUser } from '@organizer/auth';
import type { DB } from '@organizer/db';
import { sql, type Kysely } from 'kysely';
import { UserForbiddenError, type CurrentUser } from './plugins/auth.js';

const MAX_NAME = 80; // users.idp_name check (1..80)

/**
 * The provider name (`users.idp_name`) from the claims: the first non-empty trimmed value of name,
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

/** A PostgreSQL error raised by the users trigger t0_deleted (the sub of a deleted account). */
function isAccountDeletedError(err: unknown): boolean {
  const e = err as { code?: unknown; constraint?: unknown } | null;
  return e?.code === '42501' && e.constraint === 'account_deleted';
}

/** A PostgreSQL error of the users CHECK on avatar_url (a picture the database refuses). */
function isAvatarCheckError(err: unknown): boolean {
  const e = err as { code?: unknown; constraint?: unknown } | null;
  return e?.code === '23514' && e.constraint === 'users_avatar_url_check';
}

/**
 * Maps a verified caller to `users.id`, creating the user on first sign-in (the
 * schema triggers add the personal space and its owner membership in the same
 * transaction). Runs as `organizer_auth` (ADR-009). Email, the provider name (`idp_name`),
 * `email_verified` (a missing claim stores false) and the avatar (`picture`, a missing or invalid
 * claim stores null) are refreshed from the claims; the
 * name set in Organizer (`display_name`) is never touched. An unchanged row is only read (no
 * lock, no write). A concurrent first sign-in waits on the unique index and takes the
 * update/select path.
 * Throws `UserForbiddenError` with code `missing_email` when the token has no email, and
 * `account_deleted` when no user has the sub and it belongs to a deleted account
 * (`account_deleted()`, only asked on a miss; ADR-025) or the insert races a deletion (the
 * trigger t0_deleted); nothing is created then.
 */
export async function resolveUser(db: Kysely<DB>, authUser: AuthUser): Promise<CurrentUser> {
  const email = authUser.email?.trim();
  if (!email) throw new UserForbiddenError('missing_email_claim', 'missing_email');
  // With an email, its local part or the email itself is a usable name.
  const idpName = displayNameOf(authUser) ?? [...email].slice(0, MAX_NAME).join('');
  const sub = authUser.sub;
  const emailVerified = authUser.emailVerified === true;
  // the token's picture (an https URL, checked by @organizer/auth); a missing or invalid one clears it
  const picture = authUser.picture ?? null;
  const attempt = (avatarUrl: string | null) =>
    db.transaction().execute(async (trx) => {
      await sql`set local role organizer_auth`.execute(trx);
      // Common case: a known user with unchanged claims; a plain read, no row lock or write.
      // email is compared as text so a case-only change (citext equal) is still stored.
      // Tombstones (deleted accounts) have no sub, and organizer_auth cannot see them anyway.
      const found = await sql<{
        id: string;
        email: string;
        idp_name: string;
        email_verified: boolean;
        avatar_url: string | null;
      }>`
        select id, email::text as email, idp_name, email_verified, avatar_url
          from users where keycloak_sub = ${sub}`.execute(trx);
      const row = found.rows[0];
      if (
        row &&
        row.email === email &&
        row.idp_name === idpName &&
        row.email_verified === emailVerified &&
        row.avatar_url === avatarUrl
      )
        return row.id;
      if (!row) {
        const deleted = await sql<{ deleted: boolean }>`
          select account_deleted(${sub}) as deleted`.execute(trx);
        if (deleted.rows[0]?.deleted) return null;
      }
      const upserted = await sql<{ id: string }>`
        insert into users (keycloak_sub, email, idp_name, email_verified, avatar_url)
        values (${sub}, ${email}, ${idpName}, ${emailVerified}, ${avatarUrl})
        on conflict (keycloak_sub) do update
          set email = excluded.email, idp_name = excluded.idp_name,
              email_verified = excluded.email_verified, avatar_url = excluded.avatar_url
          where (users.email::text, users.idp_name, users.email_verified, users.avatar_url)
            is distinct from (excluded.email::text, excluded.idp_name, excluded.email_verified,
                              excluded.avatar_url)
        returning id`.execute(trx);
      if (upserted.rows[0]) return upserted.rows[0].id;
      const again = await trx
        .selectFrom('users')
        .select('id')
        .where('keycloak_sub', '=', sub)
        .executeTakeFirst();
      // gone meanwhile: the account was deleted between the insert's wait and now
      return again?.id ?? null;
    });
  // A picture the database CHECK refuses (users_avatar_url_check; @organizer/auth should have
  // dropped it already) never blocks a sign-in: the transaction is retried without the avatar.
  const id = await attempt(picture)
    .catch((err: unknown) => {
      if (picture !== null && isAvatarCheckError(err)) return attempt(null);
      throw err;
    })
    .catch((err: unknown) => {
      if (isAccountDeletedError(err)) return null;
      throw err;
    });
  if (id === null) throw new UserForbiddenError('account_deleted', 'account_deleted');
  return { id, sub };
}
