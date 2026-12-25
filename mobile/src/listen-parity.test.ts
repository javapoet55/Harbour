import { accountVideos, bookmarkRequest, videoCategories, videoRequest, videoStatus, videoUrl, type ListenVideo } from './listen-video-picks';
import { newCustomTopic, preferenceRequest, sourceList, suggestionRequest } from './listen-custom-topics';
import { nextPending, taskGreeting } from './voice/task-greeting';
const builtIn = [{ id: 'ai', label: 'Artificial intelligence' }, { id: 'tech', label: 'Technology' }, { id: 'sports', label: 'Sports' }];
const video: ListenVideo = { id: 'abcdefg1234', channel: 'Example creator', title: 'Test video', publishedAt: '2026-12-23T00:00:00Z', views: 101, likes: 3 };
describe('Android parity contracts', () => {
  test('subscribes to the dedicated video endpoint including custom and pinned categories', () => {
    expect(videoCategories(['ai','tech','custom:Pro basketball','sports'], builtIn).map(t=>t.id))
      .toEqual(['ai','tech','money','entertainment','news','custom:Pro basketball','sports']);
    expect(videoRequest('custom:Pro basketball')).toEqual({ action: 'videos', category: 'custom:Pro basketball' });
  });
  test('preserves the backend feed and reports shortages instead of inventing results', () => {
    expect(videoStatus({status:'ready',videos:[video]})).toMatch(/Fewer than ten/);
    expect(videoStatus({status:'disabled',videos:[]})).toMatch(/not configured/);
    expect(videoStatus({status:'unavailable',videos:[]})).toMatch(/unavailable/);
    expect(videoUrl(video.id)).toEqual('https://www.youtube.com/watch?v=abcdefg1234');
    expect(()=>videoUrl('https://other.example')).toThrow();
  });
  test('server bookmarks are owner-bound with the exact strict schema', () => {
    expect(bookmarkRequest('alice','list')).toEqual({action:'videoBookmarks',owner:'alice',operation:'list'});
    expect(bookmarkRequest('alice','save',video)).toEqual({action:'videoBookmarks',owner:'alice',operation:'save',video});
    expect(bookmarkRequest('alice','remove',video)).toEqual({action:'videoBookmarks',owner:'alice',operation:'remove',videoId:video.id});
    expect(accountVideos('alice',{owner:'alice',videos:[video]})).toEqual([video]);
    expect(()=>accountVideos('bob',{owner:'alice',videos:[video]})).toThrow();
  });
  test('supports five custom topics, rejects duplicates and retains source inputs', () => {
    expect(newCustomTopic(' Pro  basketball ',[],builtIn)).toBe('custom:Pro basketball');
    expect(()=>newCustomTopic('technology',[],builtIn)).toThrow();
    expect(()=>newCustomTopic('pro basketball',['custom:Pro basketball'],builtIn)).toThrow();
    expect(()=>newCustomTopic('Sixth',['custom:One','custom:Two','custom:Three','custom:Four','custom:Five'],builtIn)).toThrow();
    expect(sourceList('NBA, Lakers\nNBA\nWarriors')).toEqual(['NBA','Lakers','Warriors']);
    expect(()=>sourceList(Array.from({length:11},(_,i)=>'keyword'+i).join(','))).toThrow();
    expect(preferenceRequest(['ai','custom:Pro basketball'],'English',[
      {id:'custom:Pro basketball',urls:['espn.com/nba'],keywords:['NBA']},
      {id:'custom:Removed',urls:['unused.com'],keywords:[]},
    ])).toEqual({action:'interestSettings',customEditor:true,interests:['ai','custom:Pro basketball'],language:'English',
      interestSources:[{id:'custom:Pro basketball',urls:['espn.com/nba'],keywords:['NBA']}]});
    expect(suggestionRequest('custom:Pro basketball','websites')).toEqual({action:'suggest',name:'Pro basketball',field:'websites'});
    expect(suggestionRequest('custom:Pro basketball','keywords')).toEqual({action:'suggest',name:'Pro basketball',field:'keywords'});
  });
  test('personalized greeting has a safe fallback and clarification context is bounded', () => {
    expect(taskGreeting('  Sri Kumar')).toMatch(/^Hi Sri!/);
    expect(taskGreeting('')).toMatch(/^Hi there!/);
    expect(taskGreeting('<bad>')).toMatch(/^Hi there!/);
    expect(nextPending('Call Damien at 7','PM')).toBe('Call Damien at 7 PM');
    expect(nextPending('old','repeat',true)).toBeUndefined();
    expect(nextPending('x'.repeat(1000),'more')).toBeUndefined();
  });
});
