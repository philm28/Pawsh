import { supabase } from './supabase';
import { ProfilePublic, Walk } from './types';

const PUBLIC_PROFILE_COLUMNS = 'id, full_name, role, created_at';

export async function fetchPublicProfiles(
  ids: Array<string | null | undefined>,
): Promise<Map<string, ProfilePublic>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const profiles = new Map<string, ProfilePublic>();
  if (unique.length === 0) return profiles;

  const { data } = await supabase
    .from('profile_public')
    .select(PUBLIC_PROFILE_COLUMNS)
    .in('id', unique);

  for (const row of data ?? []) {
    profiles.set(row.id, row as ProfilePublic);
  }
  return profiles;
}

export async function attachWalkPublicProfiles(
  walks: Walk[],
  fields: Array<'client' | 'walker'>,
): Promise<Walk[]> {
  const ids: Array<string | null> = [];
  for (const walk of walks) {
    if (fields.includes('client')) ids.push(walk.client_id);
    if (fields.includes('walker')) ids.push(walk.walker_id);
  }

  const profiles = await fetchPublicProfiles(ids);
  return walks.map(walk => ({
    ...walk,
    client: fields.includes('client') ? profiles.get(walk.client_id) : walk.client,
    walker: fields.includes('walker') && walk.walker_id ? profiles.get(walk.walker_id) : walk.walker,
  }));
}
