import { useQuery } from '@tanstack/react-query';
import { endpoints, type Profile } from '../api';

export function useAvatar(profile: Profile | null | undefined) {
  const owner = profile?.id;
  const result = useQuery({
    queryKey: ['avatar', owner],
    enabled: !!owner,
    staleTime: 300_000,
    retry: false,
    queryFn: async () => {
      const result = await endpoints.profilePhoto();
      if (result.profile.id !== owner) throw new Error('Account changed.');
      return result.profile.photo;
    },
  });
  return result.data === undefined ? profile?.photo : result.data;
}
