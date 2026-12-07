import { isUserBanned } from '@/lib/auth/user-access'
import { describe, expect, it } from 'vitest'

describe('isUserBanned', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')

  it.each([
    { banned: false, banExpires: null, blocked: false },
    { banned: null, banExpires: new Date(now.getTime() + 1), blocked: false },
    { banned: true, banExpires: null, blocked: true },
    { banned: true, banExpires: new Date(now.getTime() + 1), blocked: true },
    { banned: true, banExpires: now, blocked: true },
    { banned: true, banExpires: new Date(now.getTime() - 1), blocked: false },
  ])('banned=$banned、期限=$banExpires の判定は $blocked', ({ blocked, ...user }) => {
    expect(isUserBanned(user, now)).toBe(blocked)
  })
})
