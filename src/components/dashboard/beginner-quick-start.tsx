'use client';

import Link from 'next/link';
import { ArrowRight, Mail, MessageSquare, QrCode, UserCheck } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';

const QUICK_ACTIONS = [
  {
    href: '/inbox',
    title: '1. Open Inbox & Reply',
    description: 'Read incoming WhatsApp messages and chat with students.',
    icon: MessageSquare,
    accent: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  },
  {
    href: '/leads',
    title: '2. View New Leads',
    description: 'Check newly captured Meta leads and send WhatsApp + Email.',
    icon: UserCheck,
    accent: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  },
  {
    href: '/agents?tab=followup',
    title: '3. Send Follow-Ups',
    description: 'One-click AI-written Email & WhatsApp follow-ups for your leads.',
    icon: Mail,
    accent: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  },
  {
    href: '/settings?tab=coexistence',
    title: '4. WhatsApp Setup',
    description: 'Check your connected WhatsApp number or Coexistence status.',
    icon: QrCode,
    accent: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  },
] as const;

export function BeginnerQuickStart() {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Quick Start — What would you like to do?
        </h2>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {QUICK_ACTIONS.map((action) => (
          <Link key={action.href} href={action.href} className="group block">
            <Card className="h-full border-border bg-card transition-all hover:border-primary/40 hover:shadow-sm">
              <CardContent className="flex h-full flex-col justify-between gap-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className={`flex h-9 w-9 items-center justify-center rounded-lg ${action.accent}`}>
                    <action.icon className="h-4 w-4" />
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-foreground">{action.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {action.description}
                  </p>
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
