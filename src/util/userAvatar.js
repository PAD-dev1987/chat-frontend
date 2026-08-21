export const DEFAULT_AVATAR_URL =
  (process.env.PUBLIC_URL || "") + "/default-avatar.png";

/** Unified blue default avatar for every user. */
export function getUserAvatarUrl(_profilePicture) {
  return DEFAULT_AVATAR_URL;
}

export function handleAvatarError(event) {
  if (!event || !event.target) return;
  event.target.onerror = null;
  event.target.src = DEFAULT_AVATAR_URL;
}
