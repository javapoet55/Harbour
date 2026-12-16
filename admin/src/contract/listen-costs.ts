import { z } from 'zod';
const number=z.number().nonnegative(), nullable=number.nullable();
export const podcastMetricsSchema=z.object({
 requests:number,pricedRequests:number,scriptPricedRequests:number,speechPricedRequests:number,scriptRequests:number,speechRequests:number,
 inputTokens:nullable,outputTokens:nullable,audioTokens:nullable,scriptCostUsd:nullable,audioCostUsd:nullable,totalCostUsd:nullable,
 inputTokenRequests:number,outputTokenRequests:number,audioTokenRequests:number
});
export const listenCostReportSchema=z.object({
 rows:z.array(z.object({key:z.string(),userId:z.string().nullable(),customer:z.string(),title:z.string().nullable(),episodeId:z.string().nullable(),
  createdAt:z.string(),state:z.enum(['complete','incomplete','not-saved']),metrics:podcastMetricsSchema})),
 customers:z.array(z.object({userId:z.string().nullable(),customer:z.string(),episodes:number,untracked:number,metrics:podcastMetricsSchema})),
 totals:podcastMetricsSchema,unattributed:z.object({requests:number,pricedRequests:number,costUsd:nullable}),
});
export type ListenCostReport=z.infer<typeof listenCostReportSchema>;
export type PodcastMetrics=z.infer<typeof podcastMetricsSchema>;
