import { describe, expect, it } from 'vitest';

import { avatarPathOf } from './avatar-path';

const USER = '11111111-1111-4111-8111-111111111111';
const FILE = '22222222-2222-4222-8222-222222222222';

describe('avatarPathOf', () => {
  it('reads the storage path from a public URL of the bucket', () => {
    expect(
      avatarPathOf(`https://x.supabase.co/storage/v1/object/public/avatars/${USER}/${FILE}.jpg`),
    ).toBe(`${USER}/${FILE}.jpg`);
  });

  it('ignores a query string', () => {
    expect(
      avatarPathOf(
        `https://x.supabase.co/storage/v1/object/public/avatars/${USER}/${FILE}.jpg?v=2`,
      ),
    ).toBe(`${USER}/${FILE}.jpg`);
  });

  it('returns null for no photo, another host path or another bucket', () => {
    expect(avatarPathOf(null)).toBeNull();
    expect(avatarPathOf('')).toBeNull();
    expect(avatarPathOf('https://example.com/me.jpg')).toBeNull();
    expect(
      avatarPathOf(`https://x.supabase.co/storage/v1/object/public/covers/${USER}/${FILE}.jpg`),
    ).toBeNull();
    expect(
      avatarPathOf('https://x.supabase.co/storage/v1/object/public/avatars/../secret.jpg'),
    ).toBeNull();
  });
});
