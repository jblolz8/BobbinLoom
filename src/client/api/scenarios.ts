/**
 * Build the URL for a Scenario Card's cover image (`GET /api/scenarios/:id/cover`).
 */
export function getScenarioCoverUrl(
  id: string,
  avatarUpdatedAt?: number,
): string {
  const encodedId = encodeURIComponent(id);
  if (avatarUpdatedAt !== undefined && avatarUpdatedAt > 0) {
    return `/api/scenarios/${encodedId}/cover?t=${encodeURIComponent(String(avatarUpdatedAt))}`;
  }
  return `/api/scenarios/${encodedId}/cover`;
}
