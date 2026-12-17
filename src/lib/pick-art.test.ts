import { expect, it } from 'vitest';
import { pickSubject } from './pick-art';
import { topics } from './listen-discovery';
import { curate } from '@/server/listen-discovery-policy';
import { requestFor } from '@/server/discovery-request';

it.each([
  ['Belgian FA considers legal action against Fifa over World Cup ban','soccer'],
  ['Arsenal end Women’s Champions League phase in style','soccer'],
  ['New Zealand post record stand before Australia hit back in second Test','cricket'],
  ['Aaron Gordon trade grades: Nuggets go all-in, Clippers add asset','basketball'],
  ['Texas Tech could forfeit CFP game if QB plays','gridiron'],
  ['Dodgers hit three home runs','baseball'],
  ['International players could alter college sports','trophy'],
  ['Championship preview','trophy'],
])('handles cached and RSS stories: %s',(title,subject)=>{
  expect(pickSubject({category:'sports',title})).toBe(subject);
});

it('uses only validated discovery subjects and keeps stories with malformed artwork',()=>{
  const topic=topics.find(t=>t.id==='sports')!;
  expect(requestFor(topic,'2026-12-17').input).toContain('gridiron');
  const url='https://www.bbc.com/sport/story';
  const story={url,title:'Record falls in final',publisher:'BBC',publishedAt:'2026-12-17',language:'English'};
  const read=(subject:unknown)=>curate([{...story,subject}],[url],topic,new Date('2026-12-17T12:00Z'))[0];
  expect(pickSubject(read('tennis'))).toBe('tennis');
  for (const bad of ['https://example.com','constructor',{},null]) {
    expect(read(bad).subject).toBeUndefined();
    expect(pickSubject(read(bad))).toBe('trophy');
  }
});
