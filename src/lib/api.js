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
    const record = (dateKey && getRecord(dateKey)) || item.record;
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
 * Flush pending edits, pull the sheet, then keep any day that exists only on this device.
 * Pending edits that failed to upload are written back so the screen does not lose them.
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
  const pendingDates = new Set(getSyncQueue().map((item) => item.record?.date).filter(Boolean));
  const merged = { ...local };
  Object.entries(remoteMap).forEach(([date, remote]) => {
    if (!pendingDates.has(date)) merged[date] = remote;
  });
  saveAttendance(merged);

  const onlyLocal = Object.keys(local).filter((key) => !remoteMap[key] && !pendingDates.has(key));
  for (const key of onlyLocal) {
    if (local[key]) await pushRecord(local[key]);
  }

  setLastSync(Date.now());
  return 'sheets';
}
