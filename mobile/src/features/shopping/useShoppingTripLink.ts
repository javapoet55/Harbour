import { useEffect, useRef } from 'react';
import { Alert, Linking } from 'react-native';
import { getApiUrl } from '../../config';

export function useShoppingTripLink(id?: string) {
  const visited = useRef('');
  const list = /^shopping-(?:task|event)-([a-f0-9]{64})$/.exec(id ?? '')?.[1];
  const url = list ? new URL('/shopping/agent?list=' + list, getApiUrl()).href : '';
  useEffect(() => {
    if (url && visited.current !== url) {
      visited.current = url;
      void Linking.openURL(url).catch(() => Alert.alert('Could not open shopping list'));
    }
  }, [url]);
  return url;
}
