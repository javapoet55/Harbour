import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useRef } from 'react';
import { Platform, Linking, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useSession } from '../store/session';
import { useConsent } from '../store/consent';
import { voiceStatus } from '../voice/conversation';
import { useCalendarDictation } from '../voice/useCalendarDictation';
import { useVoiceSession } from '../voice/useVoiceSession';
import type { VoiceScope } from '../voice/protocol';
import type { FoodVoiceContext } from '../features/shopping/foodVoice';
import { brand, useTheme } from '../theme';
import { AndroidTaskVoice } from './AndroidTaskVoice';
import { CalendarPushNote } from './CalendarPushNote';
import { withAlpha } from './SignInBackdrop';
import { TaskSymbol } from './TaskSymbol';
import { Text } from './Text';

/**
 * `AddTaskByVoiceView` (ios/App/AddTaskByVoiceView.swift:4), **body `:27-124`**, read top to bottom.
 *
 * Children followed: the private `orb` (`:138-160`), and `VoiceConversationSession`
 * (ios/Sources/NexdoCore/VoiceConversationSession.swift:81) via `src/voice/useVoiceSession.ts`.
 *
 * Android Calendar and Tasks use on-device dictation. Other modes retain their own voice shell.
 */
export type AddTaskByVoiceViewProps = {
  /** `AddTaskByVoiceView(askMode:)` (`:20`). */
  askMode?: boolean;
  /** `AddTaskByVoiceView(calendarOnly:)` (`:20`), which also narrows the tool scope. */
  calendarOnly?: boolean;
  /**
   * `AddTaskByVoiceView(askMode: true, foodContext:)` (`:64-68`): Item Alternatives' "Ask AI about this
   * item". The session's scope is `food`, the tools only look food up, and the copy is about the two items.
   */
  foodContext?: FoodVoiceContext;
  /** Closes the screen when it is not a route (Item Alternatives presents it over its own sheet). */
  onClose?: () => void;
  /** `AddTaskByVoiceView(projectID:)` (AddTaskByVoiceView.swift:59, 08a64da): Create New Task's chosen folder. */
  projectId?: string;
};

/** `AddTaskByVoiceView.swift:69-71`. The ask-mode examples changed in 8c5f969 (moments and shopping). */
const EXAMPLES = {
  calendar: ['“Dentist appointment tomorrow at 11 AM for 30 minutes”', '“Team meeting Friday at 2 PM for an hour”', '“That’s all”'],
  ask: ['“What birthdays are coming up?”', '“Add two gallons of milk to my shopping list”', '“Remind me to call Damien at 11 AM”'],
  task: ['“Call Damien tomorrow at 11 AM”', '“Actually make that noon”', '“That’s all”'],
  food: ['“Which item has more protein?”', '“What allergens are declared?”', '“How can I use this in a recipe?”'],
} as const;

/** The food consent card's body (`:308-310`). */
const FOOD_CONSENT_BODY =
  'Your voice and these two product names are shared with OpenAI. Food lookups use USDA and Open Food Facts. This conversation does not change your shopping list.';

/** The consent card's body (`:308-310`). */
const CONSENT_BODY =
  'Your voice and relevant task, calendar, and recommendation details are shared with OpenAI during this conversation. Clear task requests are saved automatically. Calls and emails still require your approval.';

export function AddTaskByVoiceView(props: AddTaskByVoiceViewProps) {
  if (Platform.OS === 'android' && props.calendarOnly && !props.foodContext)
    return <AndroidCalendarVoice onClose={props.onClose} />;
  if (Platform.OS === 'android' && !props.askMode && !props.calendarOnly && !props.foodContext)
    return <AndroidTaskVoice projectId={props.projectId} onClose={props.onClose} />;
  return <LegacyVoiceView {...props} />;
}

function AndroidCalendarVoice({ onClose }: Pick<AddTaskByVoiceViewProps, 'onClose'>) {
  const { colors, typography } = useTheme();
  const zone = useSession(s => s.profile?.timeZone);
  const voice = useCalendarDictation(close);
  const event = voice.draft?.event;
  const dismissed = useRef(false);
  function close() {
    if (dismissed.current) return;
    dismissed.current = true;
    voice.reset();
    if (onClose) onClose(); else router.back();
  }
  const action = (title: string, press: () => void, primary = false, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={press}
      style={[styles.done, { alignItems: 'center', backgroundColor: primary ? colors.tint : 'transparent', opacity: disabled ? 0.5 : 1 }]}>
      <Text style={[styles.headline, { color: primary ? '#FFFFFF' : colors.link }]}>{title}</Text>
    </Pressable>
  );
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      <View style={styles.header}>
        {action('Close', close)}
        <View style={styles.grow} />
        <Text accessibilityRole="header" style={[styles.headline, { color: colors.ink }]}>Add by Voice</Text>
        <View style={styles.grow} />
        {action('Done', close)}
      </View>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={[styles.largeTitle, styles.centred, { color: colors.ink }]}>
          {voice.draft?.conflict ? 'Schedule conflict' : event ? 'Review event' : 'Speak your appointment'}
        </Text>
        {!event && <Text style={[typography.body, styles.centred, { color: colors.secondary }]}>
          Say the event, date, start time and duration. Review it before saving.
        </Text>}
        <CalendarPushNote />
        {!voice.allowed ? (
          <View style={[styles.consent, { backgroundColor: colors.surface }]} testID="voice-consent">
            <Text style={[typography.body, { color: colors.ink }]}>Your phone transcribes your voice. NexDo screens the text before sharing it with OpenAI. Nothing is saved until you tap Create Event.</Text>
            {action('Allow and start', () => useConsent.getState().setConsent({ ai: true, voice: true }), true)}
            {action('Not now', close)}
          </View>
        ) : event ? (
          <View style={[styles.consent, { backgroundColor: colors.surface }]}>
            <Text style={[styles.title2, { color: colors.ink }]}>{event.title}</Text>
            <Text style={[typography.body, { color: colors.ink }]}>{scheduleLabel(event.startAt, zone)} – {scheduleLabel(event.endAt, zone)}</Text>
            {!!zone && <Text style={{ color: colors.secondary }}>{zone}</Text>}
            {!!event.location && <Text style={[typography.body, { color: colors.ink }]}>{event.location}</Text>}
            {!!event.notes && <Text style={[typography.body, { color: colors.secondary }]}>{event.notes}</Text>}
            {!!voice.draft?.conflict && <>
              <Text style={{ color: colors.danger }}>{voice.draft.conflict}</Text>
              {(voice.phase === 'Speaking…' || voice.phase === 'Listening…') &&
                <Text style={[typography.body, { color: colors.ink }]}>{voice.phase} {voice.draft.duplicateSlots ? 'Say a different time with AM or PM, or say “Cancel”.' : 'Say “Save anyway”, “Dictate again”, or “Cancel”.'}</Text>}
            </>}
            {voice.draft?.duplicateSlots ? <>
              {voice.draft.duplicateSlots.map(slot => (
                <View key={slot.startAt}>{action(scheduleLabel(slot.startAt, zone),
                  () => voice.draft && voice.selectSlot(voice.draft, slot), true)}</View>
              ))}
              {!voice.phase && action('Say another time', () => { if (voice.draft) void voice.resolveConflict(voice.draft); })}
            </> : action(voice.phase === 'Saving…' ? voice.phase : voice.draft?.conflict ? 'Save anyway' : 'Create Event',
              () => void voice.save(), true, voice.phase === 'Saving…')}
            {action('Dictate again', () => { voice.reset(); void voice.listen(); }, false, voice.phase === 'Saving…')}
            {action('Cancel', close, false, voice.phase === 'Saving…')}
          </View>
        ) : (
          <>
            {!!voice.message && <Text accessibilityLiveRegion="polite" style={[styles.headline, styles.centred, { color: colors.ink }]}>{voice.message}</Text>}
            {voice.phase ? <>
              <VoiceOrb muted={false} phase={voice.phase === 'Listening…' ? 'userSpeaking' : 'processing'} />
              <Text testID="voice-status" accessibilityLiveRegion="polite" style={[styles.title2, styles.centred, { color: colors.link }]}>{voice.phase}</Text>
              {voice.phase === 'Speaking…' && action('Interrupt reply', voice.interrupt)}
              {action('Stop', voice.stop)}
            </> : <>
              {action('Start listening', () => void voice.listen(), true)}
              <TextInput multiline accessibilityLabel="Type event details" placeholder="Type event details" placeholderTextColor={colors.secondary}
                value={voice.typed} onChangeText={voice.setTyped} maxLength={1000}
                style={[styles.transcript, typography.body, { color: colors.ink, backgroundColor: colors.surface }]} />
              {action('Review event', () => void voice.listen(voice.typed.trim()), false, !voice.typed.trim())}
              {action('Add manually', () => { voice.reset(); router.replace('/calendar/event/new'); })}
            </>}
          </>
        )}
        {!!voice.error && <Text accessibilityRole="alert" testID="voice-error" style={[typography.body, { color: colors.danger }]}>{voice.error}</Text>}
      </ScrollView>
    </SafeAreaView>
  );
}

function LegacyVoiceView({ askMode = false, calendarOnly = false, foodContext, onClose, projectId }: AddTaskByVoiceViewProps) {
  /**
   * `dismiss()`, at most once. Close and Done dismiss, and the session's own close (`voice.onClose`) dismisses a
   * tick later. SwiftUI ignores the second call; `router.back()` would pop the screen underneath (4fa8e21).
   */
  const dismissed = useRef(false);
  const close = () => {
    if (dismissed.current) return;
    dismissed.current = true;
    (onClose ?? (() => router.back()))();
  };
  const theme = useTheme();
  const profile = useSession((state) => state.profile);
  // `needsConsent` (`:111`, 4fa8e21), read live: withdrawing consent closes the session and brings the card back.
  const consent = useConsent();
  const needsConsent = !consent.ai || !consent.voice;

  const scope: VoiceScope = foodContext ? 'food' : calendarOnly ? 'calendar' : 'general';
  // `.task(id: startupRequest) { … if !needsConsent { await start() } }` (`:227-236`): no session without consent.
  const voice = useVoiceSession({ scope, enabled: !needsConsent, onClose: close, foodContext, projectId });

  const status = voice.starting ? 'Connecting…' : foodContext && voice.state.phase === 'toolExecution' ? 'Looking up food information…' : voiceStatus(voice.state);
  const error = voice.startupError ?? voice.state.error;
  const examples = foodContext ? EXAMPLES.food : calendarOnly ? EXAMPLES.calendar : askMode ? EXAMPLES.ask : EXAMPLES.task;
  const muteDisabled =
    voice.starting || ['idle', 'connecting', 'closing', 'disconnected', 'connectionLost'].includes(voice.state.phase);

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[styles.fill, { backgroundColor: theme.colors.background }]}>
      {/* The two blurred brand circles (`:30-32`). */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <View style={[styles.blobTop, { backgroundColor: withAlpha(brand.nexdoMagenta, 0.06) }]} />
        <View style={[styles.blobBottom, { backgroundColor: withAlpha(brand.nexdoBlue, 0.05) }]} />
      </View>

      {/* Header (`:34-38`). */}
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => {
            voice.close();
            close();
          }}
          testID="voice-close"
        >
          <View style={styles.closeRow}>
            <TaskSymbol color={theme.colors.link} name="xmark" size={17} />
            <Text style={[theme.typography.body, { color: theme.colors.link }]}>Close</Text>
          </View>
        </Pressable>
        <View style={styles.grow} />
        <Text accessibilityRole="header" style={[styles.headline, { color: theme.colors.ink }]}>
          {foodContext ? 'Ask AI about this item' : askMode ? 'Ask by Voice' : 'Add by Voice'}
        </Text>
        <View style={styles.grow} />
        {/* `Text("Close").hidden()` (`:37`): keeps the title centred. */}
        <View style={styles.closeBalance} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={[styles.largeTitle, styles.centred, { color: theme.colors.ink }]}>
          {foodContext ? 'Ask about your food' : calendarOnly ? 'Speak your appointment' : askMode ? 'Ask Nexdo anything' : 'Speak your task'}
        </Text>
        <Text style={[theme.typography.body, styles.centred, { color: theme.colors.secondary }]}>
          {foodContext
            ? `Compare ${foodContext.original.name} and ${foodContext.alternative.name}. Ask about nutrition, ingredients, or allergies.`
            : calendarOnly
            ? 'Tell me the event, date, and time. I’ll add it to your calendar.'
            : askMode
              ? // 8c5f969 (AddTaskByVoiceView.swift:42).
                'Ask about tasks, calendar, important moments, or shopping lists. Keep talking to plan or make changes.'
              : 'Tell me what you want to do. Keep talking to add more or make changes.'}
        </Text>

        <VoiceOrb muted={voice.state.muted} phase={voice.state.phase} />

        <Text
          accessibilityLiveRegion="polite"
          style={[styles.title2, styles.centred, { color: theme.colors.link }]}
          testID="voice-status"
        >
          {status}
        </Text>

        {error !== null ? (
          <Text style={[theme.typography.body, styles.centred, { color: theme.colors.danger }]} testID="voice-error">
            {error}
          </Text>
        ) : null}

        {/* `Button("Open Settings").buttonStyle(.borderedProminent)` when the microphone was refused
            (AddTaskByVoiceView.swift:97-104, b61801c). */}
        {voice.microphoneDenied ? (
          <Pressable
            accessibilityLabel="Open Settings"
            accessibilityRole="button"
            onPress={() => void Linking.openSettings()}
            style={[styles.openSettings, { backgroundColor: theme.colors.link }]}
            testID="voice-open-settings"
          >
            <Text style={[theme.typography.body, { color: '#FFFFFF' }]}>Open Settings</Text>
          </Pressable>
        ) : null}

        {/* 4fa8e21 `consentCard` (AddTaskByVoiceView.swift:143-144, :304-324): the consent question lives on the
            screen, in place of Start listening, until it is answered. */}
        {needsConsent ? (
          <View style={[styles.consent, { backgroundColor: withAlpha(theme.colors.ink, 0.05) }]} testID="voice-consent">
            <Text accessibilityRole="header" style={[styles.headline, { color: theme.colors.ink }]}>
              {foodContext ? 'Ask about food by voice?' : calendarOnly ? 'Use voice to add calendar events?' : 'Use voice to manage tasks?'}
            </Text>
            <Text style={[styles.subheadline, { color: theme.colors.secondary }]}>{foodContext ? FOOD_CONSENT_BODY : CONSENT_BODY}</Text>
            <Pressable
              accessibilityLabel="Allow and start"
              accessibilityRole="button"
              onPress={() => useConsent.getState().setConsent({ ai: true, voice: true })}
              style={[styles.openSettings, styles.leading, { backgroundColor: theme.colors.tint }]}
              testID="voice-consent-allow"
            >
              <Text style={[theme.typography.body, { color: theme.colors.onTint }]}>Allow and start</Text>
            </Pressable>
            <Pressable accessibilityLabel="Not now" accessibilityRole="button" hitSlop={8} onPress={close} style={styles.notNow} testID="voice-consent-not-now">
              <Text style={[theme.typography.body, { color: theme.colors.link }]}>Not now</Text>
            </Pressable>
          </View>
        ) : null}

        {/* dc6445c (AddTaskByVoiceView.swift:145-149): an idle screen with no live microphone and nothing wrong
            offers to start. */}
        {!needsConsent && voice.state.phase === 'idle' && !voice.starting && !voice.microphoneDenied && voice.startupError === null ? (
          <Pressable
            accessibilityLabel="Start listening"
            accessibilityRole="button"
            onPress={() => voice.start()}
            style={[styles.openSettings, { backgroundColor: theme.colors.tint }]}
            testID="voice-start-listening"
          >
            <Text style={[theme.typography.body, { color: theme.colors.onTint }]}>Start listening</Text>
          </Pressable>
        ) : null}

        {/* Where a voice-created event went (the server's `calendarPush`), and any warnings. */}
        <CalendarPushNote />

        {voice.state.transcript.length > 0 ? (
          <View style={[styles.transcript, { backgroundColor: theme.colors.surface }]}>
            <Text style={[theme.typography.body, { color: theme.colors.ink }]} testID="voice-transcript">
              {voice.state.transcript}
            </Text>
          </View>
        ) : null}

        {voice.state.reply.length > 0 ? (
          <Text style={[theme.typography.body, styles.centred, { color: theme.colors.secondary }]} testID="voice-reply">
            {voice.state.reply}
          </Text>
        ) : null}

        {voice.state.sessionCreatedTasks.length > 0 ? (
          <View style={styles.added} testID="voice-added">
            <Text style={[styles.headline, { color: theme.colors.ink }]}>Added this session</Text>
            {voice.state.sessionCreatedTasks.map((task) => (
              <View key={task.id} style={[styles.addedRow, { backgroundColor: theme.colors.surface }]}>
                <TaskSymbol color="#34C759" name="checkmark.circle.fill" size={20} />
                <View style={styles.grow}>
                  <Text style={[styles.headline, { color: theme.colors.ink }]}>{task.title}</Text>
                  {task.startAt ? (
                    <Text style={[styles.subheadline, { color: theme.colors.secondary }]}>
                      {scheduleLabel(task.startAt, profile?.timeZone)}
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        ) : voice.state.transcript.length === 0 ? (
          <View style={styles.examples}>
            <Text style={[styles.subheadline, styles.centred, { color: theme.colors.secondary }]}>
              Try saying something like:
            </Text>
            {examples.map((example) => (
              <Text key={example} style={[styles.subheadline, styles.centred, { color: theme.colors.ink }]}>
                {example}
              </Text>
            ))}
          </View>
        ) : null}
      </ScrollView>

      {/* Footer (`:76-84`). */}
      <View style={styles.footer}>
        <Pressable
          accessibilityLabel={voice.state.muted ? 'Unmute' : 'Mute'}
          accessibilityRole="button"
          accessibilityState={{ disabled: muteDisabled }}
          disabled={muteDisabled}
          onPress={voice.toggleMute}
          style={[styles.muteRow, { opacity: muteDisabled ? 0.55 : 1 }]}
          testID="voice-mute"
        >
          <TaskSymbol color={theme.colors.link} name={voice.state.muted ? 'mic.slash.fill' : 'mic.fill'} size={17} />
          <Text style={[theme.typography.body, { color: theme.colors.link }]}>{voice.state.muted ? 'Unmute' : 'Mute'}</Text>
        </Pressable>
        <View style={styles.grow} />
        <Pressable
          accessibilityLabel="Done"
          accessibilityRole="button"
          accessibilityState={{ disabled: voice.state.phase === 'closing' }}
          disabled={voice.state.phase === 'closing'}
          onPress={() => {
            voice.finish();
            if (voice.state.phase === 'idle') close();
          }}
          style={[styles.done, { backgroundColor: theme.colors.tint, opacity: voice.state.phase === 'closing' ? 0.55 : 1 }]}
          testID="voice-done"
        >
          <Text style={[theme.typography.body, { color: '#FFFFFF' }]}>Done</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

/**
 * `orb` (AddTaskByVoiceView.swift:138-160).
 *
 * VISUAL GAP: Swift drives three breathing rings and 25 capsules off a 24fps `TimelineView`. This is
 * the same composition held still — the mic disc, its gradient, its white ring, the three rings and
 * the 25 capsules at their resting heights — because a per-frame animation loop in JavaScript costs
 * more than it conveys. `accessibilityHidden` either way.
 */
function VoiceOrb({ muted, phase }: { muted: boolean; phase: string }) {
  const active = phase === 'userSpeaking' || phase === 'assistantSpeaking';
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.orb} testID="voice-orb">
      {[0, 1, 2].map((index) => (
        <View
          key={index}
          style={[
            styles.ring,
            {
              width: 185 + index * 26,
              height: 185 + index * 26,
              borderRadius: (185 + index * 26) / 2,
              borderColor: withAlpha(brand.nexdoIndigo, 0.08),
            },
          ]}
        />
      ))}
      <View style={styles.bars}>
        {Array.from({ length: 25 }, (_, index) => (
          <View
            key={index}
            style={[
              styles.bar,
              // `8 + (active ? 38 : 12) * abs(sin(...))` at rest.
              { height: 8 + (active ? 38 : 12) * Math.abs(Math.sin(index * 0.8)), backgroundColor: withAlpha(brand.nexdoIndigo, 0.28) },
            ]}
          />
        ))}
      </View>
      <LinearGradient
        colors={[brand.nexdoMagenta, brand.nexdoIndigo, brand.nexdoBlue]}
        end={{ x: 1, y: 1 }}
        start={{ x: 0, y: 0 }}
        style={styles.orbDisc}
      >
        <TaskSymbol color="#FFFFFF" name={muted ? 'mic.slash.fill' : 'mic.fill'} size={58} />
      </LinearGradient>
    </View>
  );
}

/** `date.formatted(.abbreviated, .shortened, timeZone: account)` (AddTaskByVoiceView.swift:60). */
function scheduleLabel(startAt: string, timeZone: string | undefined): string {
  const at = Date.parse(startAt);
  if (Number.isNaN(at)) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(at));
}

const styles = StyleSheet.create({
  // `.borderedProminent`: a filled capsule in the tint; 44 tall for the touch target.
  openSettings: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 22 },
  // `consentCard`: `.padding(16)`, leading, 12 apart, on a rounded 18 material.
  consent: { gap: 12, padding: 16, borderRadius: 18 },
  leading: { alignSelf: 'flex-start' },
  notNow: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  fill: { flex: 1 },
  grow: { flex: 1 },
  centred: { textAlign: 'center' },
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  subheadline: { fontSize: 15, lineHeight: 20 },

  blobTop: { position: 'absolute', width: 420, height: 420, borderRadius: 210, right: -210, top: -260 },
  blobBottom: { position: 'absolute', width: 400, height: 400, borderRadius: 200, left: -230, top: 180 },

  header: { flexDirection: 'row', alignItems: 'center', padding: 20 },
  closeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  closeBalance: { width: 58 },

  // `VStack(spacing: 18).padding(24)`
  scroll: { padding: 24, gap: 18, alignItems: 'stretch' },
  transcript: { padding: 16, borderRadius: 18 },
  added: { gap: 12 },
  addedRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16 },
  examples: { gap: 12, padding: 16 },

  orb: { height: 260, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', borderWidth: 2 },
  bars: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 6 },
  bar: { width: 5, borderRadius: 2.5 },
  orbDisc: { width: 146, height: 146, borderRadius: 73, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'rgba(255,255,255,0.8)' },

  footer: { flexDirection: 'row', alignItems: 'center', padding: 24 },
  muteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  done: { minHeight: 44, paddingHorizontal: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
