// @vitest-environment jsdom
import { render,screen,fireEvent } from '@testing-library/react';
import { expect,it } from 'vitest';
import { ListenCosts } from './listen-costs';
import type { PodcastMetrics,ListenCostReport } from '@/contract/listen-costs';
const m:PodcastMetrics={requests:2,pricedRequests:1,scriptRequests:1,speechRequests:1,scriptPricedRequests:1,speechPricedRequests:0,inputTokens:100,outputTokens:20,audioTokens:null,scriptCostUsd:.002,audioCostUsd:null,totalCostUsd:.002,inputTokenRequests:1,outputTokenRequests:1,audioTokenRequests:0};
it('shows partial cost, unavailable audio and filters by customer or podcast',()=>{
 const report:ListenCostReport={rows:[{key:'a',userId:'a',customer:'customer@example.test',title:'Article podcast',episodeId:'episode',createdAt:'2026-12-15T00:00:00Z',state:'complete',metrics:m}],customers:[{userId:'a',customer:'customer@example.test',episodes:1,untracked:0,metrics:m}],totals:m,unattributed:{requests:0,pricedRequests:0,costUsd:null}};
 render(<ListenCosts report={report}/>);
 expect(screen.getByText('Article podcast')).toBeTruthy();
 expect(screen.getAllByText(/\$0\.0020 \(partial\)/).length).toBeGreaterThan(0);
 expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'no match'}});
 expect(screen.queryByText('Article podcast')).toBeNull();
 expect(screen.getByText('No matching podcast records.')).toBeTruthy();
});
