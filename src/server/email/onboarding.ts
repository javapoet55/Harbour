import { renderEmail } from './template';
import { APP_STORE_URL, ONBOARDING_ORIGIN } from '@/server/onboarding-policy';

export const ONBOARDING_SUBJECT = 'Welcome to Nexdo — make the most of your first week';
export function renderOnboardingEmail(name: string, address: string, token: string) {
  const firstName = name.trim().split(/\s+/)[0]?.slice(0, 80) || 'there';
  return renderEmail({
    preheader: 'Plan your day, get more done with AI, and tell us how Nexdo is working for you.',
    heading: 'Welcome to Nexdo!',
    intro: 'Hi ' + firstName + ', thanks for joining Nexdo! Here are a few ways to make your first week easier.',
    sections: [{ title: 'Try these features', items: [
      'AI Planner — turn your ideas into tasks and organize your schedule.',
      'Calendar — keep tasks, events and reminders together.',
      'Nexdo Execute — prepare emails and actionable tasks with AI assistance and your approval.',
      'Nexdo Listen — turn PDFs and articles into podcast-style audio on the web.',
      'Daily brief and focus sessions — decide what matters and stay on track.',
    ] }, { title: 'Help us improve', items: ['If you have tried the iPhone app, we would love your honest App Store feedback, positive or negative. If you have not tried it yet, feel free to review it whenever you are ready. You can also contact our support team with suggestions.'] }],
    action: { label: 'View Nexdo on the App Store', url: APP_STORE_URL },
    body: ['Open Nexdo on the web: ' + ONBOARDING_ORIGIN],
    footerNote: 'This is a one-time product onboarding email from Nexdo because you created a Nexdo account. You can unsubscribe from product emails below.',
    supportAddress: 'support@nexdoai.com',
    productFooter: { mailingAddress: address, unsubscribeUrl: ONBOARDING_ORIGIN + '/api/onboarding/unsubscribe?token=' + token },
  });
}
