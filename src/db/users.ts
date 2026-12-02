import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string | null,
  role?: string | null
) {
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.uid, uid))
    .limit(1);

  const normalizedRole = role || 'CONSULTA';

  if (existing.length > 0) {
    const current = existing[0];
    if (
      (displayName && current.displayName !== displayName) ||
      (email && current.email !== email) ||
      (role && current.role !== normalizedRole)
    ) {
      const [updated] = await db
        .update(users)
        .set({
          email: email || current.email,
          displayName: displayName ?? current.displayName,
          role: normalizedRole,
          updatedAt: new Date(),
        })
        .where(eq(users.id, current.id))
        .returning();
      return updated;
    }
    return current;
  }

  const [created] = await db
    .insert(users)
    .values({
      uid,
      email,
      displayName: displayName ?? null,
      photoUrl: null,
      role: normalizedRole,
    })
    .returning();

  return created;
}
