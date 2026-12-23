import { getFullMonthGrid } from './attendance';
import { getSettings } from './storage';
import {
  excelDateFraction,
  excelHoursFraction,
  excelTimeFraction,
  getMonthName,
} from './utils';

function workbookLib(module) {
  if (module?.utils && module?.writeFile) return module;
  if (module?.default?.utils && module?.default?.writeFile) return module.default;
  return module;
}

export async function downloadTimesheet(attendance, year, month) {
  const module = await import('xlsx');
  const XLSX = workbookLib(module);
  const rows = getFullMonthGrid(attendance, year, month);
  const settings = getSettings();
  const monthName = getMonthName(month);

  const header = [
    'Employee Id',
    'Employee Name',
    'Date',
    'Check-In',
    'Check-Out',
    'Total Hours',
    'Payable Hours',
    'Status',
    'Shift(s)',
    'Comments',
  ];

  const data = [header];
  rows.forEach((row) => {
    const countedHours = row.totalHours
      ? excelHoursFraction(row.totalHours)
      : (row.status === 'Present' || row.status === 'Work from Home' || row.status === 'Checked In'
        ? excelHoursFraction(settings.defaultPayableHours)
        : 0);

    data.push([
      settings.employeeId || '',
      settings.employeeName || row.employeeName || '',
      excelDateFraction(row.date),
      row.checkIn ? excelTimeFraction(row.checkIn) : '',
      row.checkOut ? excelTimeFraction(row.checkOut) : '',
      countedHours,
      row.payableHours ? excelHoursFraction(row.payableHours) : 0,
      row.status || '',
      row.shift || '',
      row.comments || '',
    ]);
  });

  const sheet = XLSX.utils.aoa_to_sheet(data);
  const range = XLSX.utils.decode_range(sheet['!ref']);
  for (let rowIndex = 1; rowIndex <= range.e.r; rowIndex += 1) {
    const dateCell = XLSX.utils.encode_cell({ r: rowIndex, c: 2 });
    if (sheet[dateCell] && sheet[dateCell].v !== '') {
      sheet[dateCell].t = 'n';
      sheet[dateCell].z = 'dd-mmm-yyyy';
    }
    [3, 4].forEach((column) => {
      const cell = XLSX.utils.encode_cell({ r: rowIndex, c: column });
      if (sheet[cell] && sheet[cell].v !== '') {
        sheet[cell].t = 'n';
        sheet[cell].z = 'hh:mm:ss';
      }
    });
    [5, 6].forEach((column) => {
      const cell = XLSX.utils.encode_cell({ r: rowIndex, c: column });
      if (sheet[cell] && sheet[cell].v !== '') {
        sheet[cell].t = 'n';
        sheet[cell].z = '[h]:mm';
      }
    });
  }

  sheet['!cols'] = [
    { wch: 12 }, { wch: 22 }, { wch: 14 }, { wch: 12 },
    { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 16 },
    { wch: 28 }, { wch: 20 },
  ];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Sheet1');
  XLSX.writeFile(book, `Timesheet for ${monthName} ${year}.xlsx`);
}

function toSummaryStatus(status) {
  if (status === 'Weekend') return 'Weekend';
  if (status === 'Holiday') return 'Holiday';
  if (status === 'Present' || status === 'Work from Home' || status === 'Half Day' || status === 'Checked In') {
    return 'Working';
  }
  return 'Leave';
}

export async function downloadMonthlySummary(attendance, year, month) {
  const module = await import('xlsx');
  const XLSX = workbookLib(module);
  const rows = getFullMonthGrid(attendance, year, month);
  const settings = getSettings();
  const shortMonth = getMonthName(month).slice(0, 3);
  const employeeName = (settings.employeeName || rows.find((r) => r.employeeName)?.employeeName || 'Employee').trim();

  const data = [['Month', `${employeeName}_Code`]];
  let working = 0;
  let holidays = 0;
  let leaves = 0;

  rows.forEach((row) => {
    const code = toSummaryStatus(row.status);
    if (code === 'Working') working += 1;
    else if (code === 'Holiday') holidays += 1;
    else if (code === 'Leave') leaves += 1;
    data.push([excelDateFraction(row.date), code]);
  });

  const lastDayRow = rows.length + 1; // 1-indexed Excel row of last day
  const totalWeekdays = working + holidays + leaves;

  // Two blank rows before Monthly Summary (matches template layout)
  data.push([], []);
  data.push(['Monthly Summary', 'Days']);
  data.push(['Total Weekdays', totalWeekdays]);
  data.push(['Holidays', holidays]);
  data.push(['Leaves Taken', leaves]);
  data.push(['Actual Days Worked', working]);

  const sheet = XLSX.utils.aoa_to_sheet(data);
  for (let rowIndex = 1; rowIndex <= rows.length; rowIndex += 1) {
    const dateCell = XLSX.utils.encode_cell({ r: rowIndex, c: 0 });
    if (sheet[dateCell]) {
      sheet[dateCell].t = 'n';
      sheet[dateCell].z = 'dd-mmm-yyyy';
    }
  }

  const summaryStart = rows.length + 3; // 0-indexed row of "Monthly Summary"
  const rangeRef = `B2:B${lastDayRow}`;
  const formulas = [
    { r: summaryStart + 1, v: totalWeekdays, f: `COUNTIF(${rangeRef},"Working")+COUNTIF(${rangeRef},"Leave")+COUNTIF(${rangeRef},"Holiday")` },
    { r: summaryStart + 2, v: holidays, f: `COUNTIF(${rangeRef},"Holiday")` },
    { r: summaryStart + 3, v: leaves, f: `COUNTIF(${rangeRef},"Leave")` },
    { r: summaryStart + 4, v: working, f: `COUNTIF(${rangeRef},"Working")` },
  ];
  formulas.forEach(({ r, v, f }) => {
    sheet[XLSX.utils.encode_cell({ r, c: 1 })] = { t: 'n', v, f, z: '0' };
  });

  sheet['!cols'] = [{ wch: 18 }, { wch: 29 }];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, `${shortMonth} ${year}`);
  XLSX.writeFile(book, `Monthly Timesheet ${shortMonth} ${year}.xlsx`);
}
