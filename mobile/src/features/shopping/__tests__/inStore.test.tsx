import { shoppingApi } from '../../../api/shopping';
import { shoppingStore } from '../store';
import { useSession } from '../../../store/session';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import type { GroceryList } from '../../../api/shopping';
import { InStore } from '../InStore';
import { cachedPhotos, cachePhotos } from '../photoCache';
import { useTranscriptionConsent } from '../device';

const mockListen = jest.fn();
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: (name: string) => name === 'NexdoVoice' ? {listen: mockListen, stop: async () => {}} : null,
}));
const mockFiles = new Map<string, string>();
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'device/', EncodingType: {Base64: 'base64'},
  getInfoAsync: async (file: string) => ({ exists: true, size: mockFiles.get(file)?.length ?? 0 }),
  readDirectoryAsync: async (dir: string) => [...mockFiles.keys()].filter(p => p.startsWith(dir)).map(p => p.slice(dir.length)),
  deleteAsync: async (file: string) => mockFiles.delete(file),
  writeAsStringAsync: async (file: string, data: string) => mockFiles.set(file, data),
  readAsStringAsync: async (file: string) => mockFiles.get(file),
}));

const list: GroceryList = {
  id: 'list', title: 'Market', date: '2026-12-27', timeZone: 'UTC', weekly: false, revision: 1, completedAt: null, shareToken: null,
  items: [
    { id: 'a', name: 'Garlic cloves', category: 'Other', checked: false, quantity: '4', size: 'count', notes: '' },
    { id: 'b', name: 'Fresh herbs', category: 'Produce', checked: true, quantity: '1', size: 'bunch', notes: '', brand: 'Café' },
  ],
};
const patch = jest.fn(), setAwake = jest.fn(), moveFirst = jest.fn(), finish = jest.fn();
async function open() {
  await render(<InStore list={list} order={['Other','Produce']} canEdit canFinish={false} awake={false}
    setAwake={setAwake} close={jest.fn()} moveFirst={moveFirst} patch={patch} finish={finish}
    subtotal="Priced subtotal $4.99  ·  1 unpriced" summary={<Text>Price breakdown</Text>}>{null}</InStore>);
}
beforeEach(() => { jest.clearAllMocks(); useTranscriptionConsent.setState({enabled:true}); });

it('finds checked items locally, shows a placeholder and clears back to the list', async () => {
  await open();
  const search = screen.getByPlaceholderText('Search your list');
  await fireEvent.changeText(search, '  CAFE HERBS ');
  expect(screen.getByText('Fresh herbs')).toBeTruthy();
  expect(screen.getByTestId('placeholder-b')).toBeTruthy();
  await fireEvent.changeText(search, 'random');
  expect(screen.getByText('No matching items')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Clear search'));
  expect(screen.getByText('Garlic cloves')).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
  expect(screen.getByText('Complete shopping')).toBeDisabled();
});

it('uses the local speech result as a search with no cart write', async () => {
  mockListen.mockResolvedValueOnce('Herbs.');
  await open();
  await fireEvent.press(screen.getByLabelText('Search by voice'));
  await waitFor(() => expect(screen.getByDisplayValue('Herbs')).toBeTruthy());
  expect(screen.getByText('Fresh herbs')).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
});

it('respects disabled transcription and keeps text search available', async () => {
  useTranscriptionConsent.setState({enabled:false});
  await open();
  await fireEvent.press(screen.getByLabelText('Search by voice'));
  await waitFor(() => expect(screen.getByText(/Enable shopping transcription/)).toBeTruthy());
  expect(requestRecordingPermissionsAsync).not.toHaveBeenCalled();
  expect(mockListen).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByPlaceholderText('Search your list'), 'herbs');
  expect(screen.getByText('Fresh herbs')).toBeTruthy();
});

it('moves awake into More, exposes price details and preserves cart controls', async () => {
  await open();
  expect(screen.queryByText('Keep screen awake')).toBeNull();
  await fireEvent.press(screen.getByLabelText('More options'));
  await fireEvent(screen.getByLabelText('Keep screen awake'), 'valueChange', true);
  expect(setAwake).toHaveBeenCalledWith(true);
  await fireEvent.press(screen.getByText('Price details'));
  expect(screen.getByText('Price breakdown')).toBeTruthy();
  await fireEvent.press(screen.getByText('Done'));
  await fireEvent.press(screen.getByText('Move first'));
  expect(moveFirst).toHaveBeenCalledWith('Other');
  await fireEvent.press(screen.getByLabelText('Increase Garlic cloves'));
  expect(patch).toHaveBeenCalledWith(list.items[0],false,'5');
});

it('reopens the owner photo offline, isolates accounts and removes unreferenced photos', async () => {
  const photo = {...list.items[0],imageRef:'photo', imageData:'cGhvdG8='};
  const live = {...list,items:[photo]};
  const offline = {...live,offline:true,items:[{...photo,imageData:null}]};
  await cachePhotos('owner',[live],[]);
  expect((await cachedPhotos('owner',offline)).get('photo')).toBe('cGhvdG8=');
  expect((await cachedPhotos('other',offline)).size).toBe(0);
  expect((await cachedPhotos('owner',{...offline,role:'edit'})).size).toBe(0);
  await cachePhotos('owner',[list],[live]);
  expect((await cachedPhotos('owner',offline)).size).toBe(0);
});

it('downloads photos for an unopened active list and reopens it offline without calling the photos API', async () => {
  const previous = useSession.getState();
  const remote = {...list,items:[{...list.items[0], imageRef:'garlic'}]};
  const lists = jest.spyOn(shoppingApi,'lists').mockResolvedValueOnce({lists:[remote]})
    .mockRejectedValueOnce({code:'NETWORK'});
  const photos = jest.spyOn(shoppingApi,'photos').mockResolvedValue(new Map([['garlic','cGhvdG8=']]));
  try {
    useSession.setState({status:'signedIn',profile:{id:'cold-open',name:'Shopper',email:'',timeZone:'UTC'}});
    await shoppingStore.getState().refresh();
    await waitFor(() => expect(mockFiles.get('device/shopping-cold-open/list~garlic.img')).toBe('cGhvdG8='));
    useSession.setState(previous);
    shoppingStore.getState().reset();
    useSession.setState({status:'signedIn',profile:{id:'cold-open',name:'Shopper',email:'',timeZone:'UTC'}});
    await shoppingStore.getState().refresh();
    expect(shoppingStore.getState().lists[0]).toMatchObject({offline:true});
    const recovered = await shoppingStore.getState().loadPhotos(list.id);
    expect(recovered?.get('garlic')).toBe('cGhvdG8=');
    expect(photos).toHaveBeenCalledTimes(1);
  } finally {
    lists.mockRestore();
    photos.mockRestore();
    useSession.setState(previous);
    shoppingStore.getState().reset();
  }
});
