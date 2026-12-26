import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import type { Profile } from '../api/types';

export type SessionStatus = 'unknown' | 'signedOut' | 'signedIn';

type SessionState = {
  status: SessionStatus;
  profile: Profile | null;
  setProfile: (profile: Profile) => void;
  /** At launch: opens the app as whoever was signed in last, while `GET /api/me` checks the session. */
  restore: () => Promise<void>;
  clear: () => void;
};

const STORAGE_KEY = 'nexdo.lastProfile';

/** What is kept on the phone: AsyncStorage is not encrypted, so no email, phone number or photo. */
function remembered({ id, name, timeZone, preference, nextAction, shoppingAgentEnabled }: Profile): Profile {
  return { id, name, email: '', timeZone, nextAction, shoppingAgentEnabled, preference: preference ? { ...preference, phoneNumber: undefined } : preference };
}

function parsed(stored: string | null): Profile | null {
  try {
    const value = JSON.parse(stored ?? 'null') as Partial<Profile> | null;
    return typeof value?.id === 'string' && value.id && typeof value.name === 'string' && typeof value.timeZone === 'string' ? (value as Profile) : null;
  } catch {
    return null;
  }
}
let written: string | null = null;

/**
 * `profile` here may be the remembered one for a moment after launch. `useMe` never is: it stays undecided
 * until the server answers, so nothing is edited, sent or scheduled from a remembered profile.
 */
export const useSession = create<SessionState>()((set, get) => ({
  status: 'unknown',
  profile: null,
  setProfile: (profile) => {
    set({ status: 'signedIn', profile });
    const value = JSON.stringify(remembered(profile));
    if (value === written) return;
    written = value;
    void AsyncStorage.setItem(STORAGE_KEY, value).catch(() => undefined);
  },
  restore: async () => {
    const profile = parsed(await AsyncStorage.getItem(STORAGE_KEY).catch(() => null));
    if (profile && get().status === 'unknown') set({ status: 'signedIn', profile });
  },
  clear: () => {
    set({ status: 'signedOut', profile: null });
    written = null;
    void AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
  },
}));
