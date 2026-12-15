import { renderHook } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { useShoppingTripLink } from './useShoppingTripLink';
jest.mock('../../config', () => ({ getApiUrl: () => 'https://test.example' }));
const list = 'a'.repeat(64);
it.each(['task', 'event'])(
  'opens the linked %s once without putting credentials in the URL',
  async (kind) => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    try {
      const { rerender } = await renderHook(({ id }: { id: string }) => useShoppingTripLink(id), {
        initialProps: { id: 'ordinary' },
      });
      expect(open).not.toHaveBeenCalled();
      await rerender({ id: 'shopping-' + kind + '-' + list });
      await rerender({ id: 'shopping-' + kind + '-' + list });
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith('https://test.example/shopping/agent?list=' + list);
    } finally {
      open.mockRestore();
    }
  },
);
