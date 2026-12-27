import { PerformanceMonitor } from '@/components/performance-monitor';
import { ZoneRefresh } from '@/components/zone-refresh';
import Script from 'next/script';
import { headers } from 'next/headers';
import { SupportChat } from '@/components/support-chat';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Geist } from 'next/font/google';
import './globals.css';
import './parity.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-geist-sans' });

export const metadata: Metadata = {
  title: 'Nexdo — voice to-do and calendar',
  description: 'Ask what is coming up, capture tasks naturally, and never miss an important commitment.',
  manifest: '/manifest.json',
  applicationName: 'Nexdo',
  appleWebApp: { capable: true, title: 'Nexdo', statusBarStyle: 'default' },
  icons: { icon: '/favicon.ico?v=nexdo-n', apple: '/nexdo-app-180.png?v=nexdo-n' },
};

export const viewport: Viewport = {
  themeColor: '#5032f5',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The per-request nonce from the middleware's Content Security Policy. Reading it renders every page per
  // request, which a nonce requires: a prebuilt page would carry scripts the policy then blocks.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" className={`${geist.variable} h-full`}>
      {/* Extensions such as ClickUp add body attributes before React hydrates.
          Suppress only this element's mismatch; child hydration checks stay active. */}
      <body className="min-h-full antialiased" suppressHydrationWarning>{process.env.NEXDO_HEALTH_ENABLED === 'true' && <PerformanceMonitor />}<ZoneRefresh>{children}</ZoneRefresh><SupportChat /><Script src="/firebase-bridge.js" strategy="afterInteractive" nonce={nonce} /></body>
    </html>
  );
}
