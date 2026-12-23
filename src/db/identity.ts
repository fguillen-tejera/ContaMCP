import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { VerifiedIdentity } from '../auth/identity';
import { users } from './schema';

export async function findExistingIdentityOwner(binding: D1Database, identity: VerifiedIdentity) {
  const db = drizzle(binding);
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.googleSubject, identity.subject), eq(users.authProvider, identity.provider)),
    )
    .get();
  return existing?.id;
}

export async function identityOwner(binding: D1Database, identity: VerifiedIdentity) {
  // Read first so returning users avoid a D1 write transaction on every sign-in.
  const existing = await findExistingIdentityOwner(binding, identity);
  if (existing) return existing;
  const db = drizzle(binding);
  await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      googleSubject: identity.subject,
      authProvider: identity.provider,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing();
  const owner = await findExistingIdentityOwner(binding, identity);
  // A legacy global subject uniqueness conflict must deny access, never link providers by email/ID.
  if (!owner) throw new Error('Identity could not be registered.');
  return owner;
}
