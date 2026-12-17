/**
 * SIP Automation & Scheduled Installment Worker
 * DM FinTracker Backend Scheduler (Asia/Kolkata Timezone)
 *
 * Requirements:
 * - Runs daily at 06:00 AM IST (Asia/Kolkata) before market opening.
 * - Idempotently pre-generates expected installments for active plans.
 * - Uses deterministic IDs: `${sipId}_${scheduledDate.replace(/-/g, '')}`.
 * - Never marks installments as paid or allotted solely because dates pass.
 */

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { pathToFileURL } from 'node:url';

// Initialize Admin SDK if service account is provided in environment
if (getApps().length === 0) {
  if (process.env['FIREBASE_SERVICE_ACCOUNT_KEY']) {
    const serviceAccount = JSON.parse(process.env['FIREBASE_SERVICE_ACCOUNT_KEY']);
    initializeApp({ credential: cert(serviceAccount) });
  } else {
    initializeApp();
  }
}

const db = getFirestore();

// 2024–2027 NSE/BSE/AMFI Clearing Holidays (aligned 1:1 with MarketCalendarService)
const MARKET_HOLIDAYS_SET = new Set<string>([
  '2024-01-22', '2024-01-26', '2024-03-08', '2024-03-25', '2024-03-29', '2024-04-11', '2024-04-17',
  '2024-05-01', '2024-05-20', '2024-06-17', '2024-07-17', '2024-08-15', '2024-10-02', '2024-11-01',
  '2024-11-15', '2024-11-20', '2024-12-25',
  '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10', '2025-04-14',
  '2025-04-18', '2025-05-01', '2025-06-07', '2025-07-06', '2025-08-15', '2025-08-27', '2025-10-02',
  '2025-10-21', '2025-10-22', '2025-11-05', '2025-12-25',
  '2026-01-15', '2026-01-26', '2026-02-15', '2026-03-03', '2026-03-21', '2026-03-26', '2026-03-31',
  '2026-04-03', '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-08-15', '2026-09-14',
  '2026-10-02', '2026-10-20', '2026-11-08', '2026-11-10', '2026-11-24', '2026-12-25',
  '2027-01-26', '2027-03-07', '2027-03-23', '2027-03-26', '2027-04-09', '2027-04-14', '2027-05-01',
  '2027-05-17', '2027-06-15', '2027-08-15', '2027-09-04', '2027-10-02', '2027-10-10', '2027-10-29',
  '2027-11-13', '2027-12-25',
]);

/** Returns current calendar date in Asia/Kolkata (IST) represented in local year/month/day at 00:00. */
function getIstToday(): Date {
  const istStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [y, m, d] = istStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function parseLocalDate(dateStr: string): Date {
  const match = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  const d = new Date(dateStr);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function isMarketTradingDay(d: Date): boolean {
  const day = d.getDay();
  if (day === 0 || day === 6) return false; // Sunday or Saturday
  const dateStr = formatDate(d);
  return !MARKET_HOLIDAYS_SET.has(dateStr);
}

function resolveTradingDay(scheduledDate: Date): { scheduledDate: string; executionDate: string; wasShifted: boolean; reason: string } {
  const schedStr = formatDate(scheduledDate);
  const curr = new Date(scheduledDate.getFullYear(), scheduledDate.getMonth(), scheduledDate.getDate());
  let shiftDays = 0;

  while (!isMarketTradingDay(curr)) {
    curr.setDate(curr.getDate() + 1);
    shiftDays++;
  }

  const execStr = formatDate(curr);
  return {
    scheduledDate: schedStr,
    executionDate: execStr,
    wasShifted: shiftDays > 0,
    reason: shiftDays > 0
      ? `Shifted +${shiftDays} day(s) due to weekend/market holiday ➔ Executed on ${execStr}`
      : 'Open market trading day',
  };
}

function formatDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Execute daily scheduled synchronization for all active user SIPs via collectionGroup.
 */
export async function runDailySipScheduler(): Promise<{ totalUsers: number; totalSipsChecked: number; totalInstallmentsGenerated: number }> {
  console.log(`[SipScheduler] Starting scheduled sync job in Asia/Kolkata timezone at ${new Date().toISOString()}`);

  const sipsSnap = await db.collectionGroup('sips').where('status', '==', 'Active').get();
  let totalSipsChecked = 0;
  let totalInstallmentsGenerated = 0;
  const userIds = new Set<string>();

  const today = getIstToday();
  const windowStart = new Date(today.getFullYear() - 1, today.getMonth(), 1);
  const monthsAhead = 3;
  const targetDate = new Date(today.getFullYear(), today.getMonth() + monthsAhead, 1);
  const endYear = targetDate.getFullYear();
  const endMonth = targetDate.getMonth();

  for (const sipDoc of sipsSnap.docs) {
    totalSipsChecked++;
    const userId = sipDoc.ref.parent.parent?.id;
    if (userId) userIds.add(userId);

    const sip = sipDoc.data();
    const existingInstallments: any[] = sip['installments'] || [];
    const existingMap = new Map<string, any>();
    existingInstallments.forEach((inst) => {
      existingMap.set(inst.id, inst);
      if (inst.scheduledDate) existingMap.set(inst.scheduledDate, inst);
    });

    const startDate = parseLocalDate(sip['startDate'] || formatDate(today));
    const endDate = sip['endDate'] ? parseLocalDate(sip['endDate']) : null;
    const effectiveStart =
      startDate > windowStart
        ? new Date(startDate.getFullYear(), startDate.getMonth(), 1)
        : windowStart;

    let installmentNumber = existingInstallments.length;
    let newInstallmentsAdded = 0;

    const addForDate = (schedObj: Date) => {
      if (schedObj < startDate || (endDate && schedObj > endDate)) return;
      const res = resolveTradingDay(schedObj);
      const deterministicId = `${sipDoc.id}_${res.scheduledDate.replace(/-/g, '')}`;

      if (!existingMap.has(deterministicId) && !existingMap.has(res.scheduledDate)) {
        installmentNumber++;
        const newInst = {
          id: deterministicId,
          installmentNumber,
          scheduledDate: res.scheduledDate,
          executionDate: res.executionDate,
          amount: sip['amount'],
          paymentStatus: 'Pending',
          allotmentStatus: 'Pending',
          reconciliationStatus: 'Unreconciled',
          status: 'Scheduled',
          isMarketShifted: res.wasShifted,
          shiftReason: res.reason,
          autoExecuted: false,
          notes: res.wasShifted
            ? `Market holiday rollover: Scheduled on ${res.scheduledDate} ➔ Trading day ${res.executionDate}`
            : 'Scheduled for mutual fund cutoff window.',
        };

        existingInstallments.push(newInst);
        existingMap.set(deterministicId, newInst);
        existingMap.set(res.scheduledDate, newInst);
        newInstallmentsAdded++;
        totalInstallmentsGenerated++;
      }
    };

    if (sip['frequency'] === 'Weekly') {
      const targetEndDate = new Date(endYear, endMonth + 1, 0);
      const cursor = new Date(startDate);
      while (cursor < effectiveStart) {
        cursor.setDate(cursor.getDate() + 7);
      }
      while (cursor <= targetEndDate && (!endDate || cursor <= endDate)) {
        addForDate(new Date(cursor));
        cursor.setDate(cursor.getDate() + 7);
      }
    } else {
      let currYear = effectiveStart.getFullYear();
      let currMonth = effectiveStart.getMonth();
      const monthStep = sip['frequency'] === 'Quarterly' ? 3 : 1;

      while (currYear < endYear || (currYear === endYear && currMonth <= endMonth)) {
        const maxDays = new Date(currYear, currMonth + 1, 0).getDate();
        const clampedDay = Math.min(sip['sipDay'] || 10, maxDays);
        addForDate(new Date(currYear, currMonth, clampedDay));

        currMonth += monthStep;
        if (currMonth > 11) {
          currYear += Math.floor(currMonth / 12);
          currMonth = currMonth % 12;
        }
      }
    }

    if (newInstallmentsAdded > 0) {
      existingInstallments.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
      await sipDoc.ref.update({
        installments: existingInstallments,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  console.log(`[SipScheduler] Completed sync: Checked ${totalSipsChecked} SIPs across ${userIds.size} users, generated ${totalInstallmentsGenerated} upcoming installments.`);
  return {
    totalUsers: userIds.size,
    totalSipsChecked,
    totalInstallmentsGenerated,
  };
}

const isDirectEntry =
  (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) ||
  (typeof process !== 'undefined' && !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);

if (isDirectEntry) {
  runDailySipScheduler()
    .then((res) => {
      console.log('Daily SIP Scheduler run succeeded:', res);
      process.exit(0);
    })
    .catch((err) => {
      console.error('Daily SIP Scheduler run failed:', err);
      process.exit(1);
    });
}
