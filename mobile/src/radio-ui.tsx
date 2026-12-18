import type { ReactNode } from 'react';
import { Alert, Share, Linking, Text, View, TextInput } from 'react-native';
import { Chip, ui } from './Studio';
import { getApi } from './api';
type Parts = { children: ReactNode };
export const Panel = ({ children }: Parts) => (
  <View style={[ui.group, { borderRadius: 16, backgroundColor: '#20193b', padding: 12 }]}>{children}</View>
);
export const Row = ({ children }: Parts) => <View style={ui.row}>{children}</View>;
export const Label = ({ children }: Parts) => (
  <Text style={ui.text} selectable>
    {children}
  </Text>
);
export const Action = Chip;
export const Entry = ({
  title,
  value,
  set,
  limit = 500,
}: {
  title: string;
  value: string;
  set: (v: string) => void;
  limit?: number;
}) => (
  <View>
    <Text style={ui.text}>{title}</Text>
    <TextInput
      multiline
      style={ui.input}
      accessibilityLabel={title}
      value={value}
      maxLength={limit}
      onChangeText={set}
    />
  </View>
);
export const Link = ({ url, title }: { url: string; title: string }) => (
  <Chip
    title={title + ' ↗'}
    press={() => {
      if (url.startsWith('https://')) void Linking.openURL(url).catch(() => Alert.alert('Cannot open link'));
    }}
  />
);
export function approve(message: string, run: () => void) {
  Alert.alert('NexDo Listen', message, [{ text: 'Cancel' }, { text: 'Continue', onPress: run }]);
}
export async function share(code: string) {
  await Share.share({ message: code });
  return 'Paste the code in My stations to import.';
}
export async function post<T>(body: object, path = '/api/listen/studio'): Promise<T> {
  return getApi().post<T>(path, body, { timeoutMs: 60000 });
}
