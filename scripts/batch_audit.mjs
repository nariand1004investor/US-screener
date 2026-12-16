/**
 * Universal SEC 10-K Excel Export Batch Audit Script
 *
 * Usage:
 *   node scripts/batch_audit.mjs --mode top --limit 100
 *   node scripts/batch_audit.mjs --mode diverse --limit 100
 *   node scripts/batch_audit.mjs --mode retry
 *   node scripts/batch_audit.mjs --tickers META,MU,XOM,BIP,DE,TSLA
 */

import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const DEFAULT_BASE_URL = process.env.AUDIT_BASE_URL || 'http://127.0.0.1:3000';
const SCREENER_PATH = path.resolve(process.cwd(), 'public/data/revenue_screener.json');
const RESULTS_DIR = path.resolve(process.cwd(), 'audit_results');

function parseArgs(argv) {
  const opts = {
    url: DEFAULT_BASE_URL,
    mode: 'top',
    limit: 100,
    tickers: [],
    timeoutMs: 70000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Number(argv[++i]) || 100);
    else if (a === '--timeout' && argv[i + 1]) opts.timeoutMs = Math.max(5000, Number(argv[++i]) || 70000);
    else if (a === '--tickers' && argv[i + 1]) {
      opts.tickers = argv[++i]
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    }
  }
  return opts;
}

function isWarrantOrUnitOrRight(stock) {
  const t = String(stock?.ticker || '').toUpperCase();
  const c = String(stock?.company || '');
  return (
    /\.(?:WS|W|U|R)$/i.test(t) ||
    /(?:Warrants?|Units?|Rights?)\b/i.test(c)
  );
}

function selectTickers(opts) {
  if (opts.tickers.length > 0) return opts.tickers;

  if (opts.mode === 'retry') {
    if (!fs.existsSync(RESULTS_DIR)) {
      throw new Error('No audit_results directory found for --mode retry.');
    }
    const files = fs
      .readdirSync(RESULTS_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (files.length === 0) {
      throw new Error('No previous audit result JSON files found in audit_results/.');
    }
    const prev = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, files[0]), 'utf8'));
    const targets = (prev.results || [])
      .filter((r) => !['PASS', 'SKIP_422'].includes(r.status))
      .map((r) => r.ticker);
    console.log(`[retry] Loaded ${targets.length} non-PASS tickers from ${files[0]}`);
    return targets;
  }

  const screener = JSON.parse(fs.readFileSync(SCREENER_PATH, 'utf8'));
  const eligible = (screener.stocks || []).filter((s) => s?.ticker && !isWarrantOrUnitOrRight(s));

  if (opts.mode === 'diverse') {
    const picked = [];
    const seen = new Set();
    const step = Math.max(1, Math.floor(eligible.length / opts.limit));
    for (let i = 0; i < eligible.length && picked.length < opts.limit; i += step) {
      const t = eligible[i].ticker;
      if (!seen.has(t)) {
        seen.add(t);
        picked.push(t);
      }
    }
    return picked;
  }

  return eligible.slice(0, opts.limit).map((s) => s.ticker);
}

function readSheetRows(ws) {
  if (!ws || ws.rowCount < 1) return { years: [], rows: [] };
  const hdrRow = ws.getRow(1);
  const colCount = hdrRow.cellCount || 0;
  const years = [];
  for (let c = 2; c <= colCount; c++) {
    years.push(String(hdrRow.getCell(c).value ?? '').trim());
  }
  const rows = [];
  for (let rNum = 2; rNum <= ws.rowCount; rNum++) {
    const row = ws.getRow(rNum);
    const label = String(row.getCell(1).value ?? '').trim();
    const vals = [];
    for (let c = 2; c <= colCount; c++) {
      const v = row.getCell(c).value;
      vals.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
    }
    rows.push({
      rowNum: rNum,
      label,
      isBold: Boolean(row.getCell(1)?.font?.bold),
      vals,
    });
  }
  return { years, rows };
}

function auditWorkbook(wb) {
  const warnings = [];
  const isSheet = readSheetRows(wb.getWorksheet('Income Statement') || wb.getWorksheet('손익계산서'));
  const bsSheet = readSheetRows(wb.getWorksheet('Balance Sheet') || wb.getWorksheet('재무상태표'));
  const cfSheet = readSheetRows(wb.getWorksheet('Cash Flow') || wb.getWorksheet('현금흐름표'));

  // 1. BS Identity & Subtotals
  const bs = bsSheet.rows;
  const years = bsSheet.years;
  if (bs.length > 0 && years.length > 0) {
    const findIdx = (re, fromBottom = false) => {
      if (fromBottom) {
        for (let i = bs.length - 1; i >= 0; i--) {
          if (re.test(bs[i].label)) return i;
        }
        return -1;
      }
      return bs.findIndex((r) => re.test(r.label));
    };

    const caIdx = findIdx(/^total current assets$/i);
    const aIdx = findIdx(/^total assets$|^assets, total$|^assets$/i);
    const clIdx = findIdx(/^total current liabilities$/i);
    const lIdx = findIdx(/^total liabilities$/i);
    const lseIdx = findIdx(
      /^(?:total\s+)?liabilities.*(?:equity|deficit|capital)|^total capitalization and liabilities$/i,
      true
    );
    const eqIdx = findIdx(
      /^total (?:stockholders'|shareholders'|common stockholders'|common shareholders'|partners'|members')?\s*(?:equity|deficit|investment|capital)$/i,
      true
    );

    const isIntermediateCashSub = (lbl) =>
      /^total cash.*(?:marketable|short-term|investments)/i.test(lbl);
    const isUtilityPpe = (lbl) =>
      /^property,\s*plant\s+and\s+equipment|^utility\s+plant|^accumulated\s+depreciation|^total\s+(?:investments|other assets|utility plant|property)|^net\s+(?:property|utility)/i.test(
        lbl
      );
    const isMezz = (lbl) =>
      !/\bnon[-\s]?redeemable\b/i.test(lbl) &&
      (/\bmezzanine\b|\bredeemable\b|\btemporary\s+equity\b|\bconvertible\s+(?:preferred\s+stock|senior\s+notes)\b|\bsenior\s+preferred\b/i.test(
        lbl
      ) ||
        /^noncontrolling\s+interests?\b/i.test(lbl));

    const computeSectionAwareSum = (startIdx, endIdx, yi) => {
      let totalSum = 0;
      let totalCount = 0;
      let secItems = [];
      const isGrossPropItem = (sl) =>
        /^(?:plant|utility\s+plant|net\s+utility\s+plant|other\s+property|oil\s+and\s+gas\s+propert|gathering|land\b|buildings|furniture|equipment|trucks|trailers|single-family\s+properties|investment\s+propert|rental\s+homes|accumulated\s+depreciation|other$)/i.test(
          sl
        );
      for (let i = startIdx; i < endIdx; i++) {
        const r = bs[i];
        const lbl = r.label || '';
        const val = r.vals[yi];
        if (isIntermediateCashSub(lbl)) continue;

        const isFullSecSub =
          /^subtotal\s+(?:assets|liabilities)$/i.test(lbl) ||
          /^total\s+current\s+(?:assets|liabilities)$/i.test(lbl) ||
          /^total\s+(?:investments(?:\s+and\s+other\s+assets)?|other\s+assets(?:\(\d+\))?|utility\s+plant|real\s+estate\s+assets(?:,\s*net)?|non-?current\s+(?:assets|liabilities)|long-?term\s+(?:assets|liabilities)|deferred\s+credits.*liabilities|other\s+liabilities(?:\(\d+\))?)/i.test(
            lbl
          );
        const isTotalPropSub = /^total\s+property(?:,\s*plant\s+and\s+equipment)?$/i.test(lbl);
        const hasGrossPropBefore = secItems.some((it) => isGrossPropItem(it.lbl));
        const hasNetUtilityFollowup =
          /^net\s+utility\s+plant$/i.test(lbl) &&
          [bs[i + 1]?.label, bs[i + 2]?.label].some(
            (nl, off) =>
              nl &&
              /^net\s+property,?\s*plant\s+and\s+equipment/i.test(nl) &&
              typeof bs[i + 1 + off]?.vals[yi] === 'number'
          );
        const hasTotalRealEstateFollowup =
          /^(?:single-family\s+properties(?:\s+in\s+operation)?,\s*net|investment\s+propert(?:y|ies),\s*net|real\s+estate(?:\s+investments)?,\s*net)$/i.test(
            lbl
          ) &&
          [1, 2, 3, 4].some(
            (off) =>
              bs[i + off]?.label &&
              /^total\s+real\s+estate\s+assets(?:,\s*net)?$/i.test(bs[i + off].label) &&
              typeof bs[i + off].vals[yi] === 'number'
          );
        const isNetPpeSub =
          isTotalPropSub ||
          (!hasNetUtilityFollowup &&
            !hasTotalRealEstateFollowup &&
            secItems.length >= 1 &&
            typeof val === 'number' &&
            ((/^(?:net\s+)?property,?\s*(?:(?:plant\s+)?and\s+)?equipment(?:,\s*net)?$|^net\s+utility\s+plant$/i.test(
              lbl
            ) &&
              hasGrossPropBefore) ||
              (/^(?:single-family\s+properties(?:\s+in\s+operation)?,\s*net|investment\s+propert(?:y|ies),\s*net|real\s+estate(?:\s+investments)?,\s*net)$/i.test(
                lbl
              ) &&
                hasGrossPropBefore)));

        if (isFullSecSub && typeof val === 'number') {
          totalSum += val;
          totalCount++;
          secItems = [];
          continue;
        }
        if (isNetPpeSub && typeof val === 'number') {
          // Pop only contiguous trailing gross-PP&E items so earlier Cash/Receivables/Investments stay intact (UHAL, APA, NI)
          while (secItems.length > 0 && isGrossPropItem(secItems[secItems.length - 1].lbl)) {
            secItems.pop();
          }
          totalSum += val;
          totalCount++;
          continue;
        }
        // Handle REIT legacy years where held-for-sale was already rolled inside Single-family properties, net (before Total real estate assets, net existed)
        if (
          /held\s+for\s+sale/i.test(lbl) &&
          typeof val === 'number' &&
          i >= 3 &&
          /single-family\s+properties(?:\s+in\s+operation)?,\s*net/i.test(bs[i - 2]?.label || bs[i - 1]?.label || '')
        ) {
          const totalReRow = bs
            .slice(startIdx, endIdx)
            .find((rr) => /^total\s+real\s+estate\s+assets/i.test(rr.label || ''));
          if (totalReRow && totalReRow.vals[yi] === null) {
            const landVal = bs[startIdx]?.vals[yi];
            const bldgVal = bs[startIdx + 1]?.vals[yi];
            const grossVal = bs[startIdx + 2]?.vals[yi];
            if (
              typeof landVal === 'number' &&
              typeof bldgVal === 'number' &&
              typeof grossVal === 'number' &&
              Math.abs(grossVal - (landVal + bldgVal) - val) <= 3
            ) {
              continue;
            }
          }
        }
        if (/^total\s+/i.test(lbl) && !/^total\s+inventor(?:y|ies)$/i.test(lbl)) {
          if (secItems.length > 0 && typeof val === 'number') {
            totalSum += val;
            totalCount++;
            secItems = [];
          }
          continue;
        }
        if (typeof val === 'number') {
          secItems.push({ lbl, val });
        }
      }
      const remSum = secItems.reduce((s, it) => s + it.val, 0);
      return { sum: totalSum + remSum, count: totalCount + secItems.length };
    };

    let caStart = 0;
    if (caIdx > 0) {
      for (let i = caIdx - 1; i >= 0; i--) {
        if (isUtilityPpe(bs[i].label)) {
          caStart = i + 1;
          break;
        }
      }
    }

    let clStart = aIdx !== -1 && aIdx < clIdx ? aIdx + 1 : 0;
    if (clIdx !== -1) {
      for (let i = clIdx - 1; i >= clStart; i--) {
        if (/^total capitalization$|^total long-term debt$|^total common shareholders/i.test(bs[i].label)) {
          clStart = i + 1;
          break;
        }
      }
    }

    let lStart = aIdx !== -1 && aIdx < lIdx ? aIdx + 1 : 0;
    if (lIdx !== -1) {
      for (let i = (clIdx !== -1 && clIdx < lIdx ? clIdx - 1 : lIdx - 1); i >= lStart; i--) {
        if (/^total capitalization$|^total long-term debt$|^total common shareholders/i.test(bs[i].label)) {
          lStart = i + 1;
          break;
        }
      }
    }

    for (let yi = 0; yi < years.length; yi++) {
      const yr = years[yi];
      const aVal = aIdx !== -1 ? bs[aIdx].vals[yi] : null;
      const lseVal = lseIdx !== -1 ? bs[lseIdx].vals[yi] : null;
      if (aVal !== null && lseVal !== null && Math.abs(aVal - lseVal) > 4) {
        warnings.push(`BS:A!=LSE(${yr}: ${aVal} vs ${lseVal})`);
      }
      if (caIdx > caStart && bs[caIdx].vals[yi] !== null) {
        let sum = 0;
        let cnt = 0;
        for (let i = caStart; i < caIdx; i++) {
          const r = bs[i];
          if (isIntermediateCashSub(r.label)) continue;
          if (/^total /i.test(r.label) && !/^total inventor(?:y|ies)$/i.test(r.label)) continue;
          if (r.vals[yi] !== null) {
            sum += r.vals[yi];
            cnt++;
          }
        }
        const rep = bs[caIdx].vals[yi];
        const tol = Math.max(4, cnt + 1);
        if (cnt > 0 && Math.abs(sum - rep) > tol) {
          warnings.push(`BS:CA(${yr}: sum=${sum} vs ${rep})`);
        }
      }
      if (aIdx > 0 && aVal !== null) {
        const { sum, count } = computeSectionAwareSum(0, aIdx, yi);
        const tol = Math.max(5, count + 2);
        if (count > 0 && Math.abs(sum - aVal) > tol) {
          warnings.push(`BS:TOTAL_ASSETS_SUM(${yr}: sum=${sum} vs ${aVal})`);
        }
      }
      if (clIdx > clStart && bs[clIdx].vals[yi] !== null) {
        let sum = 0;
        let cnt = 0;
        for (let i = clStart; i < clIdx; i++) {
          const r = bs[i];
          if (/^total /i.test(r.label)) continue;
          if (r.vals[yi] !== null) {
            sum += r.vals[yi];
            cnt++;
          }
        }
        const rep = bs[clIdx].vals[yi];
        const tol = Math.max(4, cnt + 1);
        if (cnt > 0 && Math.abs(sum - rep) > tol) {
          warnings.push(`BS:CL(${yr}: sum=${sum} vs ${rep})`);
        }
      }
      if (lIdx > lStart && bs[lIdx].vals[yi] !== null) {
        const { sum, count } = computeSectionAwareSum(lStart, lIdx, yi);
        const lRep = bs[lIdx].vals[yi];
        const tol = Math.max(5, count + 2);
        if (count > 0 && Math.abs(sum - lRep) > tol) {
          warnings.push(`BS:TOTAL_LIAB_SUM(${yr}: sum=${sum} vs ${lRep})`);
        }
      }
      if (aVal !== null && lIdx !== -1 && bs[lIdx].vals[yi] !== null && eqIdx !== -1 && bs[eqIdx].vals[yi] !== null) {
        const lVal = bs[lIdx].vals[yi];
        const eVal = bs[eqIdx].vals[yi];
        const hasSeparateTotalEq = /total (?:equity|stockholders' equity|shareholders' equity)$/i.test(
          bs[eqIdx].label
        ) && eqIdx > 0 && /noncontrolling/i.test(bs[eqIdx - 1]?.label || '');
        const scanEnd = lseIdx > eqIdx ? lseIdx : eqIdx;
        let firstCommonEqIdx = eqIdx;
        for (let i = lIdx + 1; i < eqIdx; i++) {
          const lbl = bs[i].label || '';
          if (
            !isMezz(lbl) &&
            !/preferred/i.test(lbl) &&
            /^(?:common\s+stock|additional\s+paid-?in|paid-?in\s+capital|retained\s+(?:earnings|deficit)|accumulated\s+(?:deficit|other\s+comprehensive)|treasury\s+stock|stockholders'?\s*equity|shareholders'?\s*equity|partners'?\s*capital)/i.test(
              lbl
            )
          ) {
            firstCommonEqIdx = i;
            break;
          }
        }
        let mezz = 0;
        for (let i = lIdx + 1; i < scanEnd; i++) {
          if (i === eqIdx) continue;
          const lbl = bs[i].label || '';
          if (hasSeparateTotalEq && /^noncontrolling\s+interests?\b/i.test(lbl)) continue;
          if (
            isMezz(lbl) ||
            (i < firstCommonEqIdx &&
              !/^total\s+/i.test(lbl) &&
              /(?:preferred\s+(?:stock|shares|units)|temporary|mezzanine)/i.test(lbl)) ||
            (i > eqIdx && /noncontrolling\s+interest/i.test(lbl))
          ) {
            if (bs[i].vals[yi] !== null) mezz += bs[i].vals[yi];
          }
        }
        if (Math.abs(lVal + mezz + eVal - aVal) > 5) {
          warnings.push(`BS:A!=L+M+E(${yr}: A=${aVal}, L+M+E=${lVal + mezz + eVal})`);
        }
      }
    }
  } else {
    warnings.push('BS:EMPTY');
  }

  // 2. Core Continuity (Revenue, Net Income, Assets)
  const checkContinuity = (label, row) => {
    if (!row) {
      warnings.push(`MISSING:${label}`);
      return;
    }
    const vals = row.vals;
    const firstIdx = vals.findIndex((v) => v !== null);
    if (firstIdx === -1) {
      warnings.push(`EMPTY:${label}`);
      return;
    }
    const gapYrs = [];
    for (let i = firstIdx; i < vals.length; i++) {
      if (vals[i] === null) gapYrs.push(isSheet.years[i] || bsSheet.years[i] || i);
    }
    if (gapYrs.length > 0) {
      warnings.push(`GAP:${label}(${gapYrs.join(',')})`);
    }
  };

  const pickBestRow = (rowsList, regex) => {
    const nonDimCands = rowsList.filter((r) => !/^\s*\[/.test(r.label) && regex.test(r.label));
    const cands = nonDimCands.length > 0 ? nonDimCands : rowsList.filter((r) => regex.test(r.label));
    if (cands.length === 0) return null;
    return cands.reduce((best, cur) => {
      const bCnt = best.vals.filter((v) => v !== null).length;
      const cCnt = cur.vals.filter((v) => v !== null).length;
      if (cCnt !== bCnt) return cCnt > bCnt ? cur : best;
      const bLast = best.vals.findLastIndex((v) => v !== null);
      const cLast = cur.vals.findLastIndex((v) => v !== null);
      if (cLast !== bLast) return cLast > bLast ? cur : best;
      return cur;
    });
  };

  const revRow =
    pickBestRow(
      isSheet.rows,
      /^(?:total\s+)?(?:net\s+(?:operating\s+)?|operating\s+|consolidated\s+)?(?:revenues?(?:\s+and\s+other(?:\s+(?:revenues?|income))?)?|sales|sales and revenues?|net sales|interest income|net interest income|total interest and noninterest income|total investment income|rents and other.*revenues?)$/i
    ) || pickBestRow(isSheet.rows, /^total\s+sales\s+and\s+revenues?$|^total\s+revenues?\s+and\s+other/i);
  const netRow =
    pickBestRow(
      isSheet.rows,
      /^(?:consolidated\s+)?(?:net\s+(?:income(?:\s*\/?\s*\(loss\))?|earnings(?:\s*\/?\s*\(loss\))?|loss|\(loss\)\s+income)|profit\s*\(loss\)|income\s*\(loss\)|earnings\s+available\s+to\s+common\s+stockholders)(?:\s+(?:attributable|available)\s+to.*)?$/i
    ) || pickBestRow(isSheet.rows, /^net\s+income|^net\s+loss/i);
  const assetsRow = pickBestRow(bs, /^total assets$|^assets, total$|^assets$/i);

  checkContinuity('Revenue', revRow);
  checkContinuity('NetIncome', netRow);
  checkContinuity('Assets', assetsRow);
  if (cfSheet.rows.length === 0) warnings.push('CF:EMPTY');

  return warnings;
}

async function auditTicker(ticker, opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(`${opts.url.replace(/\/$/, '')}/api/export-excel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticker, language: 'en' }),
      signal: controller.signal,
    });
    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    if (res.status === 422) {
      const body = await res.json().catch(() => ({}));
      return { ticker, status: 'SKIP_422', httpStatus: 422, elapsedSec, warnings: [], message: body.error || '' };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ticker, status: 'ERR_5XX', httpStatus: res.status, elapsedSec, warnings: [txt.slice(0, 120)] };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const warnings = auditWorkbook(wb);
    let status = warnings.length > 0 ? 'WARN' : 'PASS';
    if (elapsedSec >= 55) {
      status = 'SLOW_55S';
    }
    return { ticker, status, httpStatus: 200, elapsedSec, warnings };
  } catch (err) {
    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    if (err?.name === 'AbortError' || elapsedSec >= opts.timeoutMs / 1000) {
      return { ticker, status: 'TIMEOUT_70S', httpStatus: 0, elapsedSec, warnings: ['Timeout'] };
    }
    return { ticker, status: 'ERR_5XX', httpStatus: 0, elapsedSec, warnings: [String(err?.message || err)] };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tickers = selectTickers(opts);
  console.log(`Auditing ${tickers.length} tickers against ${opts.url} (mode=${opts.mode})...`);

  const results = [];
  for (let i = 0; i < tickers.length; i++) {
    const r = await auditTicker(tickers[i], opts);
    results.push(r);
    const warnStr = r.warnings.length > 0 ? ` | ${r.warnings.slice(0, 3).join('; ')}` : '';
    console.log(
      `[${String(i + 1).padStart(3)}/${tickers.length}] ${r.ticker.padEnd(7)} ${r.status.padEnd(11)} ${String(r.elapsedSec).padStart(6)}s${warnStr}`
    );
  }

  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;
  const times200 = results.filter((r) => r.httpStatus === 200).map((r) => r.elapsedSec).sort((a, b) => a - b);
  const avgSec = times200.length
    ? Number((times200.reduce((a, b) => a + b, 0) / times200.length).toFixed(2))
    : 0;
  const maxSec = times200.length ? times200[times200.length - 1] : 0;

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(RESULTS_DIR, `audit_${opts.mode}_${stamp}.json`);
  fs.writeFileSync(
    outPath,
    JSON.stringify({ url: opts.url, mode: opts.mode, counts, avgSec, maxSec, results }, null, 2),
    'utf8'
  );

  console.log('\n=== Audit Summary ===');
  console.log('Counts :', counts);
  console.log(`200-OK timing: avg=${avgSec}s, max=${maxSec}s`);
  console.log(`Report : ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
