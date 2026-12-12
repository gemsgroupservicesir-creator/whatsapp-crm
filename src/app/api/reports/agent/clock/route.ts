import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import {
  loadAgentDailyReport,
  saveAgentDailyReport,
  createDefaultAgentDailyReport,
  notifyAdminsOfAgentReport,
  getTodayDateString,
} from '@/lib/reports/agent-reports';

const VALID_LOCATIONS = new Set(['office', 'remote', 'field'] as const);

export async function POST(req: NextRequest) {
  try {
    const ctx = await getCurrentAccount();
    const admin = supabaseAdmin();
    const body = await req.json().catch(() => ({}));

    const { action, location = 'office', date = getTodayDateString() } = body;

    if (action !== 'clock_in' && action !== 'clock_out') {
      return NextResponse.json(
        { error: 'Invalid action. Must be clock_in or clock_out.' },
        { status: 400 }
      );
    }

    const workLocation: 'office' | 'remote' | 'field' = VALID_LOCATIONS.has(location)
      ? location
      : 'office';

    const { data: profile } = await admin
      .from('profiles')
      .select('full_name, email, account_role')
      .eq('user_id', ctx.userId)
      .maybeSingle();

    const agentName = profile?.full_name || profile?.email?.split('@')[0] || 'Counselor';

    let report = await loadAgentDailyReport(
      admin,
      ctx.accountId,
      ctx.userId,
      date
    );

    if (!report) {
      report = createDefaultAgentDailyReport(
        ctx.accountId,
        ctx.userId,
        agentName,
        profile?.email || '',
        profile?.account_role || ctx.role,
        date
      );
    }

    const nowIso = new Date().toISOString();

    if (action === 'clock_in') {
      report.clock_in_at = nowIso;
      report.clock_out_at = null;
      report.total_working_minutes = 0;
      report.session_status = 'clocked_in';
      report.work_location = workLocation;

      await saveAgentDailyReport(admin, ctx.accountId, ctx.userId, report);

      await notifyAdminsOfAgentReport(
        admin,
        ctx.accountId,
        agentName,
        'clock_in',
        `Clocked in at ${new Date().toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
        })} (${workLocation})`
      );
    } else {
      // Clock out
      report.clock_out_at = nowIso;
      report.session_status = 'clocked_out';

      if (report.clock_in_at) {
        const startMs = new Date(report.clock_in_at).getTime();
        const endMs = new Date(nowIso).getTime();
        const durationMinutes = Math.max(0, Math.round((endMs - startMs) / (1000 * 60)));
        report.total_working_minutes = durationMinutes;
      }

      await saveAgentDailyReport(admin, ctx.accountId, ctx.userId, report);

      const hours = Math.floor(report.total_working_minutes / 60);
      const mins = report.total_working_minutes % 60;
      const durationStr = `${hours}h ${mins}m`;

      await notifyAdminsOfAgentReport(
        admin,
        ctx.accountId,
        agentName,
        'clock_out',
        `Worked ${durationStr} today (${report.work_location})`
      );
    }

    return NextResponse.json({
      success: true,
      report,
    });
  } catch (err) {
    console.error('[POST /api/reports/agent/clock] error:', err);
    return toErrorResponse(err);
  }
}
