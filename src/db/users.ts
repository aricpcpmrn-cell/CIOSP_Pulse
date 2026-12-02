import { db } from './index.ts';
import { users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName: string | null = null,
  photoUrl: string | null = null
) {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName,
        photoUrl,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName,
          photoUrl,
          updatedAt: new Date(),
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error('Database error in getOrCreateUser:', error);
    throw new Error('Falha ao sincronizar perfil do usuário.', { cause: error });
  }
}
