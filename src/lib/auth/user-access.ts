export type UserBanStatus = { banned?: boolean | null; banExpires?: Date | null }

/** Better Auth と同様に、期限を過ぎた BAN は解除扱いにする。 */
export const isUserBanned = ({ banned, banExpires }: UserBanStatus, now = new Date()): boolean =>
  banned === true && (banExpires == null || banExpires >= now)

/** エージェントの権限はボードへの所属や委任で決まる。 */
export const getUserRole = (user: { isAgent: boolean; role: string | null }): string | null =>
  user.isAgent ? null : user.role
