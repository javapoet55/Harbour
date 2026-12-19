import { useId } from 'react';
import { Bike, Bot, BriefcaseBusiness, ChartNoAxesCombined, CodeXml, Cpu, Dumbbell,
  Flag, FlaskConical, Globe2, GraduationCap, HeartPulse, Landmark, Leaf, Newspaper,
  Orbit, Plane, Rocket, Scale, ShieldCheck, Smartphone, Trophy, Users, Zap } from 'lucide-react';
import type { DiscoveryItem } from '@/lib/listen-discovery';
import { pickSubject, type Subject } from '@/lib/pick-art';

const balls = {
  soccer: '#f8fafc', basketball: '#ff8a32', cricket: '#dc264a',
  baseball: '#fff7ed', tennis: '#d4f647', gridiron: '#bd6035',
};
const icons = {
  cycling: Bike, racing: Flag, trophy: Trophy, ai: Bot, chip: Cpu, phone: Smartphone,
  security: ShieldCheck, software: CodeXml, space: Orbit, research: FlaskConical,
  climate: Leaf, energy: Zap, travel: Plane, medicine: HeartPulse, fitness: Dumbbell,
  school: GraduationCap, markets: ChartNoAxesCombined, bank: Landmark, company: BriefcaseBusiness,
  team: Users, startup: Rocket, world: Globe2, law: Scale, news: Newspaper,
} satisfies Record<Exclude<Subject,keyof typeof balls>, typeof Bike>;

function Artwork({subject, gloss}: {subject: Subject; gloss: string}) {
  if (!(subject in balls)) {
    const Icon = icons[subject as keyof typeof icons];
    return <Icon x={13} y={13} width={38} height={38} color="white" strokeWidth={1.75}/>;
  }
  if (subject === 'gridiron') return <g transform="rotate(-34 32 32)">
    <path fill={balls.gridiron} d="M5 32Q32 -1 59 32Q32 65 5 32"/>
    <path stroke="white" strokeWidth="3" d="M15 23v18M49 23v18M22 30h20M26 26v8M32 26v8M38 26v8"/>
    <path fill={gloss} d="M5 32Q32 -1 59 32Q32 65 5 32"/>
  </g>;
  return <>
    <circle cx="32" cy="32" r="21" fill={balls[subject as keyof typeof balls]}/>
    <g stroke="#191930" strokeWidth="2" fill="none" transform="rotate(-22 32 32)">
      {subject==='soccer' && <>
        <path fill="#191930" d="M32 24l8 6-3 9H27l-3-9ZM25 13l7 4 7-4Q32 10 25 13M11 32l6-7-2-5M53 32l-6-7 2-5M16 45l8-1 2 7M48 45l-8-1-2 7"/>
        <path d="M32 17v7M17 25l7 5M47 25l-7 5M24 44l3-5M40 44l-3-5"/>
      </>}
      {subject==='basketball' && <path d="M11 32h42M32 11v42M18 16Q32 32 18 48M46 16Q32 32 46 48"/>}
      {subject==='cricket' && <>
        <path stroke="#781431" d="M32 11v42"/>
        <path stroke="white" strokeDasharray="1 2" strokeWidth="3" d="M28 12v40M36 12v40"/>
      </>}
      {(subject==='baseball'||subject==='tennis') && <path stroke={subject==='tennis'?'white':'#bb213d'}
        strokeDasharray={subject==='baseball'?'3 1':undefined} d="M18 16Q35 32 18 48M46 16Q29 32 46 48"/>}
    </g>
    <circle cx="32" cy="32" r="21" fill={gloss}/>
  </>;
}

export function PickThumbnail({item}: {item: DiscoveryItem}) {
  const id = useId();
  const subject = pickSubject(item);
  const seed = parseInt(item.id.slice(0,6),16) || 0;
  const hue = seed % 360;
  return <svg className="pick-thumb" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={id+'sky'} x2="35%" y2="100%">
        <stop stopColor={`hsl(${hue} 74% 55%)`}/>
        <stop offset="1" stopColor={`hsl(${hue+46} 72% 17%)`}/>
      </linearGradient>
      <radialGradient id={id+'light'} cx="32%" cy="24%" r="76%">
        <stop stopColor="white" stopOpacity=".55"/>
        <stop offset=".47" stopOpacity="0"/>
        <stop offset="1" stopOpacity=".42"/>
      </radialGradient>
    </defs>
    <rect width="64" height="64" fill={`url(#${id}sky)`}/>
    <g transform={`rotate(${seed%180} 32 32)`} stroke="white" strokeOpacity=".19" fill="none">
      <circle cx="4" cy="8" r="34" strokeWidth="11"/>
      <circle cx="4" cy="8" r="44"/>
    </g>
    <ellipse cx="32" cy="54" rx="16" ry="3" opacity=".22"/>
    <Artwork subject={subject} gloss={`url(#${id}light)`}/>
  </svg>;
}
