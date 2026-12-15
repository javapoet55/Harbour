import { useState } from 'react';
import { Alert, Button, Linking, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '../src/components/Text';
import { filters, useExecutions, type AnalyticsDays, type ExecutionAnalytics } from '../src/components/ExecutionSummary';
import { getApiUrl } from '../src/config';
import { useTheme } from '../src/theme';

export default function ExecutionCenter() {
  const [category, setCategory] = useState('');
  const [cursor, setCursor] = useState('');
  const [days, setDays] = useState<AnalyticsDays>(30);
  const query = useExecutions(category, cursor, 25, days);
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
          <Text variant="title">Execution analytics</Text>
          <View style={{flexDirection:'row', flexWrap:'wrap'}}>
            {([7,30,90] as const).map(d => <Button key={d} title={d + ' days'} disabled={days === d} onPress={() => setDays(d)} />)}
          </View>
          {data.analytics && <AnalyticsPanel analytics={data.analytics}/>}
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

function AnalyticsPanel({analytics}: {analytics: ExecutionAnalytics}) {
  const theme = useTheme();
  const m = analytics.totals;
  const tiles = [['Execution records',m.total],['Provider accepted',m.providerAccepted],['Store-confirmed pickups',m.storeConfirmed],['Ready for pickup',m.storeReady],['Rejected submissions',m.rejected],['Uncertain / unknown',m.uncertain]] as const;
  return <View style={{gap:10,padding:12,borderWidth:1,borderColor:theme.colors.fieldBorder,borderRadius:12}}>
    <Text>Records created in this period · latest known status</Text>
    <Text>Updated {new Date(analytics.asOf).toLocaleString()}</Text>
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      {tiles.map(([label,n]) => <View key={label} style={{width:'47%',minWidth:100,padding:8,borderRadius:8,backgroundColor:theme.colors.fieldSurface}}><Text variant="title">{n}</Text><Text>{label}</Text></View>)}
    </View>
    {!m.total && <Text>No execution records in this period.</Text>}
    {Object.entries(m.counts).map(([key,n]) => <Text key={key}>{filters[key as keyof typeof filters]}: {n}</Text>)}
    <Text variant="title">Agent breakdown</Text>
    {([['Email Execute', analytics.agents.email],['Shopping List Agent', analytics.agents.shopping]] as const).map(([label,value]) => <View key={label} style={{gap:4}}>
      <Text>{label}: {value.total} records</Text><Text>{value.providerAccepted} provider accepted · {value.rejected} rejected · {value.uncertain} uncertain</Text>
      {label==='Shopping List Agent' && <Text>{value.storeConfirmed} confirmed · {value.storeReady} ready</Text>}
    </View>)}
    <Text>Provider acceptance does not prove delivery. Outcome metrics can overlap. This snapshot does not count every attempt or retry.</Text>
  </View>;
}
