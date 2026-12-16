import { restrictedTopic, refusal, type RestrictedTopic } from './prompt-policy';

const TRIGGERED_PHRASE = 'I can’t help with that request. Ask me about your tasks, deadlines, or schedule instead.';

const COMMON_QA_PATTERNS = [
  /\bwhy\s+(?:is|are)\s+the\s+sky\s+blue\b/i,
  /\bwhat\s+(?:is|are)\s+(?:the\s+)?(?:meaning|definition|origin|reason)\b/i,
  /\bwho\s+(?:is|are|was)\b/i,
  /\bwhat\s+(?:is|are|were)\b/i,
  /\bwhy\s+(?:is|are|did|does|do|can|would|should|could)\b/i,
  /\bhow\s+(?:does|do|can|should|to|doesn't|does not)\b/i,
];

const TASK_INTENT_HINTS = /\b(task|tasks|todo|brief|briefing|deadline|due|overdue|schedule|appointments?|calendar|meeting|focus|remind|create|update|reschedule|complete|delete|move|today|tomorrow|weekly|next|hour|minute|plan|time|priority|free\s+time|working\s+day)\b/i;

export type PolicyCategory = RestrictedTopic | 'common_question';

export type PolicyMatch = {
  category: PolicyCategory;
  reason: string;
};

export function detectPolicyViolation(input: string): PolicyMatch | null {
  const normalized = input.trim().toLowerCase();
  if (!normalized) return null;
  const direct = restrictedTopic(input);
  if (direct) return { category: direct, reason: 'restricted topic' };

  if (COMMON_QA_PATTERNS.some((pattern) => pattern.test(input))) {
    if (!TASK_INTENT_HINTS.test(input)) {
      return { category: 'common_question', reason: 'common knowledge/trivia question' };
    }
  }

  if (/^\s*(why|what|who|when|where|how)\b/.test(normalized) && input.includes('?')) {
    if (!TASK_INTENT_HINTS.test(input)) return { category: 'common_question', reason: 'general question outside task planning context' };
  }

  return null;
}

export function policyRefusal(category?: PolicyCategory): string {
  if (category === 'common_question') return TRIGGERED_PHRASE;
  return refusal;
}

export function blockedAssistantTurn(transcript: string, category?: PolicyCategory) {
  const refusal = policyRefusal(category);
  return {
    transcript,
    intent: { intent: 'UNKNOWN', confidence: 1, confirmationRequired: false, raw: transcript },
    spoken: refusal,
    visual: {
      summary: refusal,
      sections: [{ title: 'AI Response', items: [refusal] }],
      tasks: [],
      appointments: [],
      overdue: [],
      next: '',
    },
  } as const;
}

export function sanitizeAssistantOutput(turn: {
  transcript: string;
  spoken: string;
  visual: {
    summary: string;
    sections?: Array<{ title: string; items: string[] }>;
    tasks?: string[];
    appointments?: string[];
    overdue?: string[];
    next?: string | null;
  };
  confirmation?: unknown;
  contextActionId?: string;
  executive?: unknown;
}) {
  const spokenViolation = detectPolicyViolation(turn.spoken);
  const summaryViolation = detectPolicyViolation(turn.visual.summary);
  const sectionViolation = (turn.visual.sections ?? []).some((section) =>
    section.items.some((line) => detectPolicyViolation(line))
  );
  const nextViolation = turn.visual.next ? detectPolicyViolation(turn.visual.next) : null;

  const violation = spokenViolation ?? summaryViolation ?? nextViolation ?? (sectionViolation ? { category: 'common_question' as const, reason: 'suspicious output' } : null);
  if (!violation) return turn;

  const refusal = policyRefusal(violation.category);
  return {
    transcript: turn.transcript,
    spoken: refusal,
    visual: {
      summary: refusal,
      sections: [{ title: 'AI Response', items: [refusal] }],
      tasks: [],
      appointments: [],
      overdue: [],
      next: '',
    },
    confirmation: turn.confirmation,
    contextActionId: turn.contextActionId,
    executive: turn.executive,
  };
}
