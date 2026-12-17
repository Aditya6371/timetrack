import { CONFIG } from '../config';
import {
  enqueueSync,
  getAttendance,
  getRecord,
  getSettings,
  getShifts,
  getSyncQueue,
  saveAttendance,
  saveSettings,
  saveShifts,
  setLastSync,
  unqueueSync,
} from './storage';
import { applyTheme } from './theme';
import { chooseAttendanceRecord } from './utils';

export function apiEnabled() {
  return Boolean(CONFIG.API_URL && String(CONFIG.API_URL).trim());
}

async function parseResponse(response) {
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Google Sheets returned a page instead of JSON. Redeploy the web app and confirm the URL ends with /exec.');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function request(action, payload = {}, method = 'GET') {
  if (!apiEnabled()) return null;

  if (method === 'GET') {
    const url = new URL(CONFIG.API_URL);
    url.searchParams.set('action', action);
    Object.entries(payload).forEach(([key, value]) => {
      if (value != null && value !== '') url.searchParams.set(key, value);
    });
    const response = await fetch(url.toString());
    return parseResponse(response);
  }

  const response = await fetch(CONFIG.API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, ...payload }),
    redirect: 'follow',
  });
  return parseResponse(response);
}

const pushes = new Map();

async function sendRecord(record) {
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  enqueueSync({ type: 'save_record', record, token });
  try {
    await request('save_record', { record }, 'POST');
    unqueueSync(record.date, token);
    setLastSync(Date.now());
  } catch (error) {
    console.warn('Push record failed:', error);
  }
}

export function pushRecord(record) {
  if (!apiEnabled() || !record?.date) return Promise.resolve();
  const prior = pushes.get(record.date) || Promise.resolve();
  const run = prior.then(() => sendRecord(record), () => sendRecord(record));
  pushes.set(record.date, run);
  run.finally(() => {
    if (pushes.get(record.date) === run) pushes.delete(record.date);
  });
  return run;
}

export async function pushSettings(settings = getSettings(), shifts = getShifts()) {
  if (!apiEnabled()) return;
  try {
    await request('save_settings', { settings, shifts }, 'POST');
    setLastSync(Date.now());
  } catch (error) {
    console.warn('Push settings failed:', error);
  }
}

export async function flushQueue() {
  if (!apiEnabled() || !navigator.onLine) return;
  const queue = getSyncQueue();
  if (!queue.length) return;

  for (const item of queue) {
    const dateKey = item.record?.date || item.dateKey;
    const current = dateKey ? getRecord(dateKey) : null;
    const record = chooseAttendanceRecord([item.record, current].filter(Boolean));
    if (record) await pushRecord(record);
  }
}

function applyRemoteSettings(settingsData) {
  if (settingsData?.settings) {
    const remote = settingsData.settings;
    saveSettings({
      employeeName: remote.employeeName || '',
      employeeId: remote.employeeId || '',
      defaultPayableHours: Number(remote.defaultPayableHours) || 8,
      payableHoursRule: remote.payableHoursRule || 'fixed',
      weeklyHoursGoal: Number(remote.weeklyHoursGoal) || 40,
      defaultShiftId: remote.defaultShiftId || 'shift_1',
      theme: remote.theme || 'system',
    });
    applyTheme(getSettings().theme || 'system');
  }
  if (settingsData?.shifts?.length) saveShifts(settingsData.shifts);
}

/**
 * Upload this device's pending queue, pull the sheet, then treat the sheet as source of truth.
 * That way a check-in on the phone shows up on the PC after sync (and the other way around).
 * Days that exist only on this device are uploaded. Failed uploads stay queued and win locally.
 */
export async function syncNow() {
  if (!apiEnabled()) return 'local';
  if (!navigator.onLine) return 'offline';

  await flushQueue();
  const [settingsData, attendanceData] = await Promise.all([
    request('settings'),
    request('attendance_all'),
  ]);

  applyRemoteSettings(settingsData);

  const grouped = {};
  (attendanceData?.records || []).forEach((record) => {
    if (!record?.date) return;
    (grouped[record.date] ||= []).push(record);
  });
  const remoteMap = {};
  Object.entries(grouped).forEach(([date, rows]) => {
    remoteMap[date] = chooseAttendanceRecord(rows);
  });

  const local = getAttendance();
  const pendingByDate = new Map();
  getSyncQueue().forEach((item) => {
    if (item.record?.date) pendingByDate.set(item.record.date, item.record);
  });

  // Start from the sheet so phone/PC see the same shared attendance.
  const merged = { ...remoteMap };
  const pushBack = [];

  Object.entries(local).forEach(([date, localRecord]) => {
    if (pendingByDate.has(date)) {
      merged[date] = pendingByDate.get(date);
      return;
    }
    if (!remoteMap[date]) {
      merged[date] = localRecord;
      pushBack.push(localRecord);
    }
  });

  saveAttendance(merged);

  for (const record of pushBack) {
    await pushRecord(record);
  }

  setLastSync(Date.now());
  return 'sheets';
}
