import { todayCommitmentCounts } from './lib/dailyBrief';
import { DEFAULT_TASK_QUERY, snapshot } from './lib/taskQuery';
import { fillMissingPhotoFields, screenedObservations } from './features/shopping/photo-observations';
import type { GroceryItem } from './api/shopping';
import type { NexdoTask } from './api';
import { listenTabs } from './android-listen-tabs';

test('today summary has two separate commitment counts, including zero',()=>{
 expect(todayCommitmentCounts('Today At A Glance','1 calendar appointments · 5 open tasks')).toEqual({calendar:1,tasks:5});
 expect(todayCommitmentCounts('Today At A Glance','0 calendar appointments · 1 open task')).toEqual({calendar:0,tasks:1});
 expect(todayCommitmentCounts('Other','1 calendar appointments · 5 open tasks')).toBeNull();
 expect(todayCommitmentCounts('Today At A Glance','Unrelated insight')).toBeNull();
});
test('briefing includes open tasks due today or overlapping today, not completed tasks',()=>{
 const now=Date.parse('2026-12-24T12:00:00Z');
 const task=(id:string,startAt:string,dueAt:string|null,status='OPEN')=>({id,startAt,dueAt,status,title:id,durationMin:120,priority:'NORMAL'} as NexdoTask);
 const tasks=[task('overlap','2026-12-23T23:00:00Z',null),task('due','2026-12-25T01:00:00Z','2026-12-24T13:00:00Z'),task('outside','2026-12-25T01:00:00Z',null),task('done','2026-12-24T13:00:00Z',null,'COMPLETED')];
 expect(snapshot({...DEFAULT_TASK_QUERY,briefingToday:true},tasks,'UTC',now).tasks.map(t=>t.id)).toEqual(['overlap','due']);
});
test('screened observations cannot include URLs/contact details or long numbers',()=>{
 expect(screenedObservations({labels:[' Fruit ','Fruit'],text:['Mango','a@example.com','https://example.com','123456789']})).toEqual({labels:['Fruit'],text:['Mango']});
});
test('product recognition never overwrites manually entered fields',()=>{
 const item:GroceryItem={id:'i',name:'My apples',brand:'My brand',category:'Other',quantity:'2',size:'',notes:'My note',imageData:null,checked:false};
 const result=fillMissingPhotoFields(item,{name:'Apple',brand:'Different',category:'Produce',size:'3 lb',notes:'Different',confidence:'high'});
 expect(result).toMatchObject({name:'My apples',brand:'My brand',quantity:'2',category:'Produce',size:'3 lb',notes:'My note'});
});
test('radio is accessible as a separate Listen destination',()=>expect(listenTabs).toContain('My AI Radio'));

import { taskToolRequest } from './voice/task-greeting';
test('voice tools create future tasks and correct only the last confirmed task',()=>{
 const now=Date.parse('2026-12-24T12:00:00Z');
 const plan={action:'create' as const,title:'Call dentist',durationMin:15,scheduledAt:null};
 expect(taskToolRequest(plan,null,now)).toEqual({name:'create_task',arguments:{title:'Call dentist',durationMin:15,scheduledAt:'2026-12-24T12:01:00.000Z'}});
 const correction={...plan,action:'correct' as const,title:'Call doctor'};
 expect(taskToolRequest(correction,null,now)).toBeNull();
 expect(taskToolRequest(correction,{id:'last-confirmed',title:'Call dentist',durationMin:15},now)).toEqual({name:'update_task',arguments:{title:'Call doctor',durationMin:15,taskId:'last-confirmed'}});
 expect(taskToolRequest({...plan,scheduledAt:'2026-12-23T12:00:00Z'},null,now)).toBeNull();
});
