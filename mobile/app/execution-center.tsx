import { useState } from 'react';
import { Alert, Button, Linking, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '../src/components/Text';
import { filters, useExecutions } from '../src/components/ExecutionSummary';
import { getApiUrl } from '../src/config';
import { useTheme } from '../src/theme';

export default function ExecutionCenter() {
  const [category, setCategory] = useState('');
  const [cursor, setCursor] = useState('');
  const query = useExecutions(category, cursor);
  const theme = useTheme();
  const data = query.data;
  function choose(value: string) {
    setCursor('');
    setCategory(value);
  }
  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.background }}
      contentContainerStyle={{ padding: 16, gap: 12 }}
    >
      <Button
        title="Refresh history"
        onPress={() => {
          if (cursor) setCursor('');
          else void query.refetch();
        }}
      />
      {query.isError ? (
        <Text accessibilityRole="alert">Execution history unavailable.</Text>
      ) : !data ? (
        <Text>Loading executions…</Text>
      ) : (
        <>
          <Button
            title={
              'All (' +
              Object.values(data.counts).reduce((sum, n) => sum + n, 0) +
              ')'
            }
            disabled={!category}
            onPress={() => choose('')}
          />
          {Object.entries(data.counts).map(([value, n]) => (
            <Button
              key={value}
              disabled={category === value}
              title={filters[value as keyof typeof filters] + ' (' + n + ')'}
              onPress={() => choose(value)}
            />
          ))}
          {!data.items.length && <Text>No executions in this view.</Text>}
          {data.items.map((item) => (
            <View key={item.id} style={{ gap: 6, paddingVertical: 10 }}>
              <Text variant="title">{item.title}</Text>
              <Text>
                {item.agent === 'email'
                  ? 'Email Execute'
                  : 'Shopping List Agent'}{' '}
                · {filters[item.category]}
              </Text>
              <Text>{item.detail}</Text>
              <Text>Created {new Date(item.createdAt).toLocaleString()}</Text>
              {item.taskAvailable && (
                <Button
                  title="Open task"
                  onPress={() =>
                    router.push({
                      pathname: '/task/[id]',
                      params: { id: item.taskId },
                    })
                  }
                />
              )}
              {item.reviewUrl && (
                <Button
                  title={
                    item.agent === 'email' ? 'Review email' : 'Open trip review'
                  }
                  onPress={() => {
                    const path = item.reviewUrl!;
                    if (
                      path.startsWith('/execution-center/email?task=') ||
                      path.startsWith('/shopping/agent?list=')
                    )
                      void Linking.openURL(
                        new URL(path, getApiUrl()).href,
                      ).catch(() => Alert.alert('Could not open review'));
                  }}
                />
              )}
            </View>
          ))}
          {data.nextCursor && (
            <Button
              title="Older executions"
              onPress={() => setCursor(data.nextCursor!)}
            />
          )}
        </>
      )}
    </ScrollView>
  );
}
